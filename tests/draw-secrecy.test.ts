import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { getPersonAnswer } from "../src/domain/answers";
import { listPeopleWithStatus } from "../src/domain/delivery/queries";
import type { Assignment } from "../src/domain/draw/chain";
import { repairChain, repairOption } from "../src/domain/draw/repair-chain";
import { countUpdates, listResults, resendFailedUpdates, resendResult } from "../src/domain/draw/results";
import { drawEvent, runAutoDraws } from "../src/domain/draw/run";
import { closeExpiredEvents } from "../src/domain/close";
import { tally } from "../src/domain/tally";
import { loadTallySnapshot } from "../src/domain/tally-snapshot";
import { sendOutboxMessage } from "../src/whatsapp/outbox-worker";
import { resetDatabase } from "./helpers/db";
import { addOptions, chainOf, closedEvent } from "./helpers/draw-fixtures";
import { addPerson, createEvent, reloadEvent } from "./helpers/event-fixtures";
import { stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const { drawAssignments, outboxMessages } = schema;

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/**
 * What reaches the browser is tested in tests/e2e/no-leak.spec.ts against a production build. This keeps
 * the same promise on every `npm test`, one layer down.
 */
describe("who drew whom never leaves the server", () => {
  describe("in the source", () => {
    const files = sourceFiles("src").filter((file) => !file.endsWith(".test.ts"));
    const mentioning = (pattern: RegExp) =>
      files.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => relative("src", file));

    it("only the code that draws, repairs or sends touches the table", () => {
      expect(mentioning(/drawAssignments|draw_assignments/).sort()).toEqual([
        "db/schema.ts",
        "domain/draw/repair-chain.ts",
        "domain/draw/run.ts",
        "whatsapp/messages.ts",
      ]);
    });

    it("no page or action can import the chain, or what builds a message", () => {
      const panel = /from "[^"]*(draw\/chain|whatsapp\/messages|outbox-worker)"/;
      expect(files.filter((file) => file.startsWith("src/app/") && panel.test(readFileSync(file, "utf8")))).toEqual([]);
    });
  });

  describe("in the logs, and in what the panel's queries answer", () => {
    let stack: Awaited<ReturnType<typeof startWhatsappStack>>;
    let clock = new Date("2026-12-20T12:00:00Z").getTime();

    beforeAll(async () => {
      stack = await startWhatsappStack();
    });
    afterAll(async () => {
      await stack.stop();
      const boss = globalThis.__amigoBoss;
      globalThis.__amigoBoss = undefined;
      if (boss) await (await boss).stop({ graceful: false });
    });
    beforeEach(async () => {
      await resetDatabase();
      stack.simulator.reset();
      stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    });

    async function sendAllQueued(eventId: string) {
      const queued = await db()
        .select({ id: outboxMessages.id })
        .from(outboxMessages)
        .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.state, "queued")));
      for (const { id } of queued) {
        await sendOutboxMessage(id, new Date((clock += 10_000)));
        await stack.simulator.settled();
      }
    }

    function captureLogs() {
      const lines: unknown[][] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, method).mockImplementation((...args) => void lines.push(args));
      }
      return () => lines.flat().map(String).join("\n");
    }

    it("the whole path logs no one: draw, sends, a failure, a repair, the Update and a resend", async () => {
      const logged = captureLogs();
      const fixture = await closedEvent();
      const { event, ana, bruno, carla, forced, leftOut } = fixture;
      const crew = [ana, bruno, carla, forced, leftOut];

      await drawEvent(event.id);
      stack.simulator.script("undeliverable_131026_refused", { to: ana.phone });
      await sendAllQueued(event.id);
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);
      await resendResult(event.id, ana.id);
      await resendFailedUpdates(event.id);
      await sendAllQueued(event.id);

      const text = logged();
      expect(text).toContain("[graph-simulator]");
      for (const person of crew) {
        expect(text).not.toContain(person.id);
        expect(text).not.toContain(person.phone);
        if (person.fullName) expect(text).not.toContain(person.fullName);
      }
      expect(text).not.toContain("Alergia a amendoim");
    });

    /** Rewrites the secret, moving the Update with it: the same Event, in a world where someone else drew X. */
    async function rewrite(eventId: string, chain: Assignment[], update?: { from: string; to: string }) {
      await db().delete(drawAssignments).where(eq(drawAssignments.eventId, eventId));
      await db()
        .insert(drawAssignments)
        .values(chain.map((pair) => ({ eventId, ...pair })));
      if (update) {
        await db()
          .update(outboxMessages)
          .set({ personId: update.to })
          .where(
            and(
              eq(outboxMessages.eventId, eventId),
              eq(outboxMessages.kind, "update"),
              eq(outboxMessages.personId, update.from),
            ),
          );
      }
    }

    /** Everything the panel's queries hand to pages, for one Event. */
    async function panelView(eventId: string, personIds: string[]) {
      const event = await reloadEvent(eventId);
      return {
        results: await listResults(eventId),
        updates: await countUpdates(eventId),
        people: await listPeopleWithStatus(event),
        tally: tally(await loadTallySnapshot(db(), event)),
        persons: await Promise.all(personIds.map((id) => getPersonAnswer(eventId, id))),
        options: await Promise.all(personIds.map((id) => repairOption(eventId, id))),
      };
    }

    it("the panel's queries answer the same, whoever really drew whom", async () => {
      const { event, ana, bruno, carla, forced, leftOut } = await closedEvent();
      await drawEvent(event.id);
      await sendAllQueued(event.id);
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      const everyone = [ana.id, bruno.id, carla.id, forced.id, leftOut.id];
      const before = await panelView(event.id, everyone);

      // Reverse the loop: every pair flips, so whoever got the Update is no longer anyone's real giver of X.
      const chain = await chainOf(event.id);
      const [{ personId: giver }] = await db()
        .select({ personId: outboxMessages.personId })
        .from(outboxMessages)
        .where(and(eq(outboxMessages.eventId, event.id), eq(outboxMessages.kind, "update")));
      const reversed = chain.map(({ giverId, receiverId }) => ({ giverId: receiverId, receiverId: giverId }));
      const someoneElse = chain.find((pair) => pair.giverId !== giver)?.giverId as string;
      await rewrite(event.id, reversed, { from: giver, to: someoneElse });

      expect(await panelView(event.id, everyone)).toEqual(before);
    });

    it("the Tally's page data keeps one order, whatever order Postgres finds its rows in", async () => {
      // Without this, a page differs from itself between two query plans, and the browser test can't tell
      // that apart from a leak.
      const event = await createEvent({ stage: "closed" });
      const { inimigo, amigolate, cheap, middle, dear } = await addOptions(event.id);
      const [low, high] = [inimigo.id, amigolate.id].sort();
      const person = await addPerson(event.id, { answerStatus: "participating", fullName: "Ana" });
      await db().insert(schema.variationVotes).values({ personId: person.id, variationId: high });
      await db().insert(schema.variationVotes).values({ personId: person.id, variationId: low });
      // An update stores a new copy of the row, so these now sit after their neighbors on disk.
      await db().update(schema.variations).set({ label: "Inimigo" }).where(eq(schema.variations.id, inimigo.id));
      await db().update(schema.priceRanges).set({ label: "Barato" }).where(eq(schema.priceRanges.id, cheap.id));

      // The plan Postgres picks changes as a table grows, so this forces the one that reads rows as stored.
      const snapshot = await db().transaction(async (tx) => {
        await tx.execute(sql`set local enable_indexscan = off`);
        await tx.execute(sql`set local enable_indexonlyscan = off`);
        await tx.execute(sql`set local enable_bitmapscan = off`);
        return loadTallySnapshot(tx, event);
      });

      expect(snapshot.people[0].ticks).toEqual([low, high]);
      expect(snapshot.variations.map((option) => option.id)).toEqual([inimigo.id, amigolate.id]);
      expect(snapshot.priceRanges.map((option) => option.id)).toEqual([cheap.id, middle.id, dear.id]);
    });

    describe("when the database refuses a write of the chain", () => {
      const refuseChainWrites = async () => {
        await db().execute(sql`
          create function refuse_chain() returns trigger language plpgsql as
          $$ begin raise exception 'chain is down'; end $$
        `);
        await db().execute(sql`
          create trigger refuse_chain before insert or update or delete on draw_assignments
          for each row execute function refuse_chain()
        `);
      };
      const allowChainWrites = async () => {
        await db().execute(sql`drop trigger if exists refuse_chain on draw_assignments`);
        await db().execute(sql`drop function if exists refuse_chain`);
      };
      afterEach(allowChainWrites);

      /** Drizzle's message spells out the parameters, which here are the pairs, and callers log messages. */
      function expectNoOneNamed(failure: Error, people: { id: string }[]) {
        expect(failure).toBeInstanceOf(Error);
        expect(failure.message).not.toContain("params");
        expect(failure.message).not.toContain("draw_assignments");
        expect((failure as Error & { cause?: unknown }).cause).toBeUndefined();
        for (const person of people) expect(failure.message).not.toContain(person.id);
      }

      it("the draw's error carries no pair", async () => {
        const { event, ana, bruno, carla, forced } = await closedEvent();
        await refuseChainWrites();

        const failure = await drawEvent(event.id).catch((error: Error) => error);

        expectNoOneNamed(failure as Error, [ana, bruno, carla, forced]);
      });

      it("the auto-draw's log carries no pair", async () => {
        const past = new Date(Date.now() - 60_000);
        const { event, ana, bruno, carla, forced } = await closedEvent({
          stage: "collecting",
          deadlineAt: past,
          autoDraw: true,
        });
        await closeExpiredEvents();
        await refuseChainWrites();
        const logged = captureLogs();

        await runAutoDraws();

        const text = logged();
        expect(text).toContain(event.id);
        expect(text).not.toContain("params");
        for (const person of [ana, bruno, carla, forced]) expect(text).not.toContain(person.id);
      });

      it("the repair's error carries no pair", async () => {
        const { event, ana, bruno, carla, forced } = await closedEvent();
        await drawEvent(event.id);
        await refuseChainWrites();

        const failure = await repairChain(event.id, carla.id).catch((error: Error) => error);

        expectNoOneNamed(failure as Error, [ana, bruno, carla, forced]);
      });
    });
  });
});
