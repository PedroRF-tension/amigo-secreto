import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { repairChain, repairOption } from "../src/domain/draw/repair-chain";
import { drawEvent } from "../src/domain/draw/run";
import { removePerson } from "../src/domain/people/edit";
import { loadTallySnapshot } from "../src/domain/tally-snapshot";
import { tally } from "../src/domain/tally";
import { resetDatabase } from "./helpers/db";
import {
  addOptions,
  answered,
  chainOf,
  closedEvent,
  expectSingleLoop,
  ids,
  recipients,
} from "./helpers/draw-fixtures";
import { createEvent, reloadEvent, reloadPerson } from "./helpers/event-fixtures";
import { stubWhatsappEnv } from "./helpers/whatsapp";

const NOW = new Date("2026-12-20T12:00:00Z");
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";

/** A drawn Event with this many people in the loop. */
async function drawnEvent(size: number) {
  const event = await createEvent({ stage: "closed", closeReason: "manual", closedAt: NOW });
  const { inimigo, amigolate, middle } = await addOptions(event.id);
  const members = [];
  for (let index = 0; index < size; index += 1) {
    members.push(await answered(event.id, [inimigo], middle, `Pessoa ${index}`));
  }
  const leftOut = await answered(event.id, [amigolate], null, "Fora");
  const result = await drawEvent(event.id, { now: NOW });
  if (!result.ok) throw new Error(result.code);
  return { event, members, leftOut, chain: await chainOf(event.id) };
}

const giverOf = (chain: Awaited<ReturnType<typeof chainOf>>, personId: string) =>
  chain.find((pair) => pair.receiverId === personId)?.giverId as string;
const receiverOf = (chain: Awaited<ReturnType<typeof chainOf>>, personId: string) =>
  chain.find((pair) => pair.giverId === personId)?.receiverId as string;

describe("repairChain, removing someone after the draw", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("hands the removed person's target to their giver, and nobody else's target moves", async () => {
    const { event, members, chain } = await drawnEvent(5);
    const [removed] = members;
    const giver = giverOf(chain, removed.id);
    const target = receiverOf(chain, removed.id);

    expect(await repairChain(event.id, removed.id, NOW)).toEqual({ ok: true });

    const after = await chainOf(event.id);
    expectSingleLoop(after, ids(...members.slice(1)));
    expect(receiverOf(after, giver)).toBe(target);
    for (const pair of after.filter((p) => p.giverId !== giver)) {
      expect(receiverOf(chain, pair.giverId)).toBe(pair.receiverId);
    }
  });

  it("queues exactly one Update, for the giver", async () => {
    const { event, members, chain } = await drawnEvent(5);
    const [removed] = members;

    await repairChain(event.id, removed.id, NOW);

    expect(await recipients(event.id, "update")).toEqual([giverOf(chain, removed.id)]);
  });

  it("adds no new Results or notices for anyone", async () => {
    const { event, members, leftOut } = await drawnEvent(5);

    await repairChain(event.id, members[0].id, NOW);

    expect(await recipients(event.id, "result")).toEqual(ids(...members));
    expect(await recipients(event.id, "left_out")).toEqual(ids(leftOut));
  });

  it("answers with nothing that could name the giver", async () => {
    const { event, members } = await drawnEvent(5);

    const answer = await repairChain(event.id, members[0].id, NOW);

    expect(Object.keys(answer)).toEqual(["ok"]);
  });

  it("marks them as out, and keeps their row and answer", async () => {
    const { event, members } = await drawnEvent(5);
    const [removed] = members;

    await repairChain(event.id, removed.id, NOW);

    const after = await reloadPerson(removed.id);
    expect(after.removedFromDrawAt).toEqual(NOW);
    expect(after.fullName).toBe("Pessoa 0");
    expect(after.answerStatus).toBe("participating");
  });

  it("reads them as out in the Tally without moving the frozen choices", async () => {
    const { event, members } = await drawnEvent(5);
    const before = await reloadEvent(event.id);

    await repairChain(event.id, members[0].id, NOW);

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("drawn");
    expect(after.chosenVariationId).toBe(before.chosenVariationId);
    expect(after.chosenPriceRangeId).toBe(before.chosenPriceRangeId);
    const result = tally(await loadTallySnapshot(db(), after));
    expect(result.eligibleIds).not.toContain(members[0].id);
    expect(result.people.find((person) => person.id === members[0].id)?.reason).toBe("removed");
  });

  it("doesn't turn a repair into an override, so the admin's decisions stay as they were", async () => {
    const { event, members } = await drawnEvent(5);

    await repairChain(event.id, members[0].id, NOW);

    expect((await reloadPerson(members[0].id)).override).toBeNull();
    const snapshot = await loadTallySnapshot(db(), await reloadEvent(event.id));
    expect(snapshot.people.find((person) => person.id === members[0].id)).toMatchObject({ override: null, removed: true });
  });

  it("can go down to a mutual pair at 3 people", async () => {
    const { event, members } = await drawnEvent(3);

    expect(await repairChain(event.id, members[0].id, NOW)).toEqual({ ok: true });

    expectSingleLoop(await chainOf(event.id), ids(members[1], members[2]));
  });

  it("is blocked at 2 people, changing nothing", async () => {
    const { event, members, chain } = await drawnEvent(2);

    const answer = await repairChain(event.id, members[0].id, NOW);

    expect(answer.ok).toBe(false);
    expect(await chainOf(event.id)).toEqual(chain);
    expect(await recipients(event.id, "update")).toEqual([]);
    expect((await reloadPerson(members[0].id)).removedFromDrawAt).toBeNull();
  });

  it("is blocked once repairs bring it down to 2", async () => {
    const { event, members } = await drawnEvent(3);
    await repairChain(event.id, members[0].id, NOW);

    expect((await repairChain(event.id, members[1].id, NOW)).ok).toBe(false);
    expect(await recipients(event.id, "update")).toHaveLength(1);
  });

  it.each(["draft", "collecting", "closed"] as const)("refuses an Event in %s", async (stage) => {
    const event = await createEvent({ stage });
    const { inimigo, middle } = await addOptions(event.id);
    const person = await answered(event.id, [inimigo], middle);

    expect((await repairChain(event.id, person.id, NOW)).ok).toBe(false);
  });

  it("refuses someone who isn't in the loop", async () => {
    const { event, leftOut } = await drawnEvent(4);

    expect((await repairChain(event.id, leftOut.id, NOW)).ok).toBe(false);
    expect(await recipients(event.id, "update")).toEqual([]);
  });

  it("refuses someone already removed, so their old giver gets no second Update", async () => {
    const { event, members } = await drawnEvent(5);
    await repairChain(event.id, members[0].id, NOW);

    expect((await repairChain(event.id, members[0].id, NOW)).ok).toBe(false);
    expect(await recipients(event.id, "update")).toHaveLength(1);
  });

  it("refuses someone from another Event", async () => {
    const { event } = await drawnEvent(3);
    const other = await drawnEvent(3);

    expect((await repairChain(event.id, other.members[0].id, NOW)).ok).toBe(false);
    expect((await repairChain(UNKNOWN_ID, other.members[0].id, NOW)).ok).toBe(false);
  });

  it("commits the new chain and the Update together, or neither", async () => {
    const { event, members, chain } = await drawnEvent(4);
    await db().execute(sql`
      create function refuse_outbox() returns trigger language plpgsql as
      $$ begin raise exception 'outbox is down'; end $$
    `);
    await db().execute(sql`
      create trigger refuse_outbox before insert on outbox_messages
      for each row execute function refuse_outbox()
    `);

    try {
      await expect(repairChain(event.id, members[0].id, NOW)).rejects.toThrow();
    } finally {
      await db().execute(sql`drop trigger refuse_outbox on outbox_messages`);
      await db().execute(sql`drop function refuse_outbox`);
    }

    const sorted = (rows: typeof chain) => [...rows].sort((a, b) => a.giverId.localeCompare(b.giverId));
    expect(sorted(await chainOf(event.id))).toEqual(sorted(chain));
    expect((await reloadPerson(members[0].id)).removedFromDrawAt).toBeNull();
  });

  it("settles two repairs racing each other, leaving one intact loop", async () => {
    const { event, members } = await drawnEvent(5);
    const [first, second] = members;

    const answers = await Promise.all([repairChain(event.id, first.id, NOW), repairChain(event.id, second.id, NOW)]);

    expect(answers).toEqual([{ ok: true }, { ok: true }]);
    expectSingleLoop(await chainOf(event.id), ids(...members.slice(2)));
    expect(await recipients(event.id, "update")).toHaveLength(2);
  });

  it("removePerson still sends people here after the draw", async () => {
    const { event, members } = await drawnEvent(3);

    expect((await removePerson(event.id, members[0].id)).ok).toBe(false);
    expect((await reloadPerson(members[0].id)).removedFromDrawAt).toBeNull();
  });
});

describe("repairOption, what the person's page offers", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("offers removal to someone in a loop of 3 or more", async () => {
    const { event, members } = await drawnEvent(3);
    expect(await repairOption(event.id, members[0].id)).toBe("available");
  });

  it("explains a block at 2 people", async () => {
    const { event, members } = await drawnEvent(2);
    expect(await repairOption(event.id, members[0].id)).toBe("too_few_people");
  });

  it("knows who isn't in the loop", async () => {
    const { event, leftOut } = await drawnEvent(3);
    expect(await repairOption(event.id, leftOut.id)).toBe("not_in_chain");
  });

  it("knows who already left", async () => {
    const { event, members } = await drawnEvent(4);
    await repairChain(event.id, members[0].id, NOW);
    expect(await repairOption(event.id, members[0].id)).toBe("not_in_chain");
  });

  it("agrees with the command, for everyone on the drawn fixture", async () => {
    const { event, ana, leftOut } = await closedEvent();
    await drawEvent(event.id, { now: NOW });

    expect(await repairOption(event.id, ana.id)).toBe("available");
    expect(await repairOption(event.id, leftOut.id)).toBe("not_in_chain");
    const updated = await db().select().from(schema.events).where(eq(schema.events.id, event.id));
    expect(updated[0].stage).toBe("drawn");
  });
});
