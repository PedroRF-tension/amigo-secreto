import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { formProgress } from "../src/domain/answers";
import { closeEvent, closeExpiredEvents, reopenEvent } from "../src/domain/close";
import { drawEvent, runAutoDraws } from "../src/domain/draw/run";
import { lockEvent } from "../src/domain/events/lock";
import { setPersonOverride, setWinnerOverride } from "../src/domain/overrides";
import { tally } from "../src/domain/tally";
import { loadTallySnapshot } from "../src/domain/tally-snapshot";
import { resetDatabase } from "./helpers/db";
import {
  addOptions,
  answered,
  chainOf,
  closedEvent,
  expectSingleLoop,
  ids,
  outboxOf,
  recipients,
} from "./helpers/draw-fixtures";
import { addPerson, createEvent, reloadEvent, untilBlockedOnLock } from "./helpers/event-fixtures";
import { stubWhatsappEnv } from "./helpers/whatsapp";

const { outboxMessages, variationVotes } = schema;

const NOW = new Date("2026-12-20T12:00:00Z");
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";


describe("drawEvent, the admin's button", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("moves a closed Event to drawn, with one loop through everyone eligible", async () => {
    const { event, ana, bruno, carla, forced } = await closedEvent();

    expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: true });

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("drawn");
    expect(after.drawnAt).toEqual(NOW);
    expectSingleLoop(await chainOf(event.id), ids(ana, bruno, carla, forced));
  });

  it("freezes the winning Variation and Price Range", async () => {
    const { event, options } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    const after = await reloadEvent(event.id);
    expect(after.chosenVariationId).toBe(options.inimigo.id);
    expect(after.chosenPriceRangeId).toBe(options.middle.id);
  });

  it("queues a Result for each person in the loop", async () => {
    const { event, ana, bruno, carla, forced } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    expect(await recipients(event.id, "result")).toEqual(ids(ana, bruno, carla, forced));
  });

  it("queues a Left-out notice only for who answered, didn't tick the winner and wasn't forced in", async () => {
    const { event, leftOut } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    expect(await recipients(event.id, "left_out")).toEqual(ids(leftOut));
  });

  it("sends nothing to who never answered or was excluded", async () => {
    const { event, silent, excluded } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    const messaged = (await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, event.id))).map(
      (row) => row.personId,
    );
    for (const person of [silent, excluded]) expect(messaged).not.toContain(person.id);
  });

  // Nobody can decline any more, but the enum is expand-only and production rows may still hold the value.
  it("counts a legacy declined row as not participating: no votes, no Form completed, no draw, no message", async () => {
    const { event, options } = await closedEvent();
    const legacy = await addPerson(event.id, {
      answerStatus: "declined",
      fullName: "Recusou",
      openedAt: NOW,
      priceVoteId: options.dear.id,
    });
    await db().insert(variationVotes).values({ personId: legacy.id, variationId: options.inimigo.id });

    const result = tally(await loadTallySnapshot(db(), event));
    expect(result.people).toContainEqual({ id: legacy.id, eligible: false, reason: "no_answer" });
    expect(result.variation.counts).toContainEqual({ id: options.inimigo.id, votes: 3 });
    expect(result.priceRange.counts).toContainEqual({ id: options.dear.id, votes: 0 });
    expect(formProgress(legacy)).toBe("opened");

    expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: true });

    const inChain = (await chainOf(event.id)).flatMap((pair) => [pair.giverId, pair.receiverId]);
    expect(inChain).not.toContain(legacy.id);
    const messaged = (await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, event.id))).map(
      (row) => row.personId,
    );
    expect(messaged).not.toContain(legacy.id);
  });

  it("gives someone forced in a Result even if they ticked something else, and no notice", async () => {
    const { event, leftOut, options } = await closedEvent();
    await setPersonOverride(event.id, leftOut.id, "include");
    // Forced in, their price vote counts and ties the range.
    await setWinnerOverride(event.id, "priceRange", options.middle.id);

    expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: true });

    expect(await recipients(event.id, "left_out")).toEqual([]);
    expect(await recipients(event.id, "result")).toContain(leftOut.id);
  });

  it("queues in the people's own order, so the order sends go out doesn't trace the loop", async () => {
    const { event, ana, bruno, carla, forced } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    const rows = await db()
      .select({ personId: outboxMessages.personId })
      .from(outboxMessages)
      .where(and(eq(outboxMessages.eventId, event.id), eq(outboxMessages.kind, "result")))
      .orderBy(sql`ctid`);
    expect(rows.map((row) => row.personId)).toEqual([ana.id, bruno.id, carla.id, forced.id]);
  });

  it("uses the admin's picks over the votes", async () => {
    const { event, options, leftOut, bruno, forced, ana, carla } = await closedEvent();
    await setWinnerOverride(event.id, "variation", options.amigolate.id);
    await setWinnerOverride(event.id, "priceRange", options.dear.id);

    expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: true });

    const after = await reloadEvent(event.id);
    expect(after.chosenVariationId).toBe(options.amigolate.id);
    expect(after.chosenPriceRangeId).toBe(options.dear.id);
    expectSingleLoop(await chainOf(event.id), ids(leftOut, bruno, forced));
    expect(await recipients(event.id, "left_out")).toEqual(ids(ana, carla));
  });

  describe("refuses, leaving the Event closed with nothing written", () => {
    async function expectUntouched(eventId: string) {
      expect((await reloadEvent(eventId)).stage).toBe("closed");
      expect((await reloadEvent(eventId)).chosenVariationId).toBeNull();
      expect(await chainOf(eventId)).toEqual([]);
      expect(await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId))).toEqual([]);
    }

    it("a tied Variation: only the auto-draw breaks ties by itself", async () => {
      const event = await createEvent({ stage: "closed" });
      const { inimigo, amigolate, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);
      await answered(event.id, [amigolate], middle);

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "variation_tied" });
      await expectUntouched(event.id);
    });

    it("a tied Price Range", async () => {
      const event = await createEvent({ stage: "closed" });
      const { inimigo, cheap, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], cheap);
      await answered(event.id, [inimigo], middle);

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "price_range_tied" });
      await expectUntouched(event.id);
    });

    it("no Variation, because nobody voted", async () => {
      const event = await createEvent({ stage: "closed" });
      await addOptions(event.id);
      await addPerson(event.id);
      await addPerson(event.id);

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "no_variation" });
      await expectUntouched(event.id);
    });

    it("no Price Range, because only people forced in are eligible", async () => {
      const event = await createEvent({ stage: "closed" });
      const { inimigo } = await addOptions(event.id);
      await setWinnerOverride(event.id, "variation", inimigo.id);
      await addPerson(event.id, { override: "include", nameOverride: "Ana" });
      await addPerson(event.id, { override: "include", nameOverride: "Bruno" });

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "no_price_range" });
      await expectUntouched(event.id);
    });

    it("fewer than 2 eligible People", async () => {
      const event = await createEvent({ stage: "closed" });
      const { inimigo, amigolate, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);
      await answered(event.id, [inimigo], middle);
      const ana = await answered(event.id, [amigolate], middle);
      await setWinnerOverride(event.id, "variation", amigolate.id);
      await setWinnerOverride(event.id, "priceRange", middle.id);
      expect(ana.id).toBeTruthy();

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "too_few_eligible" });
      await expectUntouched(event.id);
    });

    it("when WhatsApp isn't configured, since the Results couldn't go out", async () => {
      const { event } = await closedEvent();
      vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");

      expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "whatsapp_not_configured" });
      await expectUntouched(event.id);
    });
  });

  it.each(["draft", "collecting", "drawn"] as const)("refuses an Event in %s", async (stage) => {
    const event = await createEvent({ stage });

    expect(await drawEvent(event.id, { now: NOW })).toEqual({ ok: false, code: "wrong_stage" });
    expect((await reloadEvent(event.id)).stage).toBe(stage);
  });

  it("reports an Event that doesn't exist", async () => {
    expect(await drawEvent(UNKNOWN_ID, { now: NOW })).toEqual({ ok: false, code: "not_found" });
  });

  it("commits the draw and its outbox rows together, or neither", async () => {
    const { event } = await closedEvent();
    await db().execute(sql`
      create function refuse_outbox() returns trigger language plpgsql as
      $$ begin raise exception 'outbox is down'; end $$
    `);
    await db().execute(sql`
      create trigger refuse_outbox before insert on outbox_messages
      for each row execute function refuse_outbox()
    `);

    try {
      await expect(drawEvent(event.id, { now: NOW })).rejects.toThrow();
    } finally {
      await db().execute(sql`drop trigger refuse_outbox on outbox_messages`);
      await db().execute(sql`drop function refuse_outbox`);
    }

    expect((await reloadEvent(event.id)).stage).toBe("closed");
    expect(await chainOf(event.id)).toEqual([]);
  });

  it("draws once when pressed twice at the same time", async () => {
    const { event, ana, bruno, carla, forced } = await closedEvent();

    const results = await Promise.all([drawEvent(event.id, { now: NOW }), drawEvent(event.id, { now: NOW })]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, code: "wrong_stage" }]);
    expectSingleLoop(await chainOf(event.id), ids(ana, bruno, carla, forced));
    expect(await outboxOf(event.id, "result")).toHaveLength(4);
  });

  it("waits behind whoever holds the Event lock, and counts what they changed", async () => {
    const { event, ana, bruno, carla, forced } = await closedEvent();

    let drawing: ReturnType<typeof drawEvent> | undefined;
    await db().transaction(async (tx) => {
      await lockEvent(tx, event.id);
      drawing = drawEvent(event.id, { now: NOW });
      await untilBlockedOnLock();
      await tx.update(schema.people).set({ override: "exclude" }).where(eq(schema.people.id, forced.id));
    });

    expect(await drawing).toEqual({ ok: true });
    expectSingleLoop(await chainOf(event.id), ids(ana, bruno, carla));
  });

  it("stops an override racing it: after the draw everything is frozen", async () => {
    const { event, options } = await closedEvent();

    await drawEvent(event.id, { now: NOW });

    expect(await setWinnerOverride(event.id, "variation", options.amigolate.id)).toEqual({
      ok: false,
      code: "wrong_stage",
    });
  });

  it("clears an old auto-draw banner", async () => {
    const { event } = await closedEvent({ autoDrawBlockedReason: "too_few_eligible" });

    await drawEvent(event.id, { now: NOW });

    expect((await reloadEvent(event.id)).autoDrawBlockedReason).toBeNull();
  });

  it("takes its randomness from a CSPRNG, not Math.random", async () => {
    const { event } = await closedEvent();
    const random = vi.spyOn(Math, "random");

    await drawEvent(event.id, { now: NOW });

    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });
});

describe("the deadline sweep's auto-draw", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  const BEFORE = new Date(NOW.getTime() - 60_000);
  const LATER = new Date(NOW.getTime() + 60_000);
  const expiring = { stage: "collecting", deadlineAt: BEFORE, autoDraw: true } as const;

  /** What the minute tick does for Events. */
  async function sweep(now = NOW, rng?: (below: number) => number) {
    await closeExpiredEvents(now);
    return runAutoDraws(now, rng);
  }

  it("draws an Event when its deadline closes it, with Results and notices queued", async () => {
    const { event, ana, bruno, carla, forced, leftOut } = await closedEvent(expiring);

    expect(await sweep()).toEqual([event.id]);

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("drawn");
    expect(after.closeReason).toBe("deadline");
    expect(after.drawnAt).toEqual(NOW);
    expectSingleLoop(await chainOf(event.id), ids(ana, bruno, carla, forced));
    expect(await recipients(event.id, "result")).toEqual(ids(ana, bruno, carla, forced));
    expect(await recipients(event.id, "left_out")).toEqual(ids(leftOut));
  });

  it("doesn't draw an Event with auto-draw off", async () => {
    const { event } = await closedEvent({ ...expiring, autoDraw: false });

    expect(await sweep()).toEqual([]);

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("closed");
    expect(after.autoDrawBlockedReason).toBeNull();
  });

  it("doesn't draw after a manual close, even with auto-draw on", async () => {
    const { event } = await closedEvent({ stage: "collecting", deadlineAt: LATER, autoDraw: true });
    await closeEvent(event.id, NOW);

    expect(await sweep(LATER)).toEqual([]);

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("closed");
    expect(after.closeReason).toBe("manual");
    expect(after.drawnAt).toBeNull();
  });

  it("heals a crash between closing and drawing on the next tick", async () => {
    const { event } = await closedEvent(expiring);
    await closeExpiredEvents(NOW);

    expect(await runAutoDraws(LATER)).toEqual([event.id]);

    expect((await reloadEvent(event.id)).stage).toBe("drawn");
  });

  it("waits for WhatsApp to be configured, then catches up", async () => {
    const { event } = await closedEvent(expiring);
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");

    expect(await sweep()).toEqual([]);
    const waiting = await reloadEvent(event.id);
    expect(waiting.stage).toBe("closed");
    expect(waiting.autoDrawBlockedReason).toBeNull();

    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
    expect(await runAutoDraws(LATER)).toEqual([event.id]);
  });

  describe("preset overrides", () => {
    it("honors the Variation and Price Range picked while collecting", async () => {
      const { event, options, bruno, leftOut, forced, ana, carla } = await closedEvent(expiring);
      await setWinnerOverride(event.id, "variation", options.amigolate.id);
      await setWinnerOverride(event.id, "priceRange", options.dear.id);

      await sweep();

      const after = await reloadEvent(event.id);
      expect(after.chosenVariationId).toBe(options.amigolate.id);
      expect(after.chosenPriceRangeId).toBe(options.dear.id);
      expectSingleLoop(await chainOf(event.id), ids(bruno, leftOut, forced));
      expect(await recipients(event.id, "left_out")).toEqual(ids(ana, carla));
    });

    it("honors people excluded and included while collecting", async () => {
      const { event, ana, bruno, carla, forced, excluded } = await closedEvent(expiring);

      await sweep();

      expectSingleLoop(await chainOf(event.id), ids(ana, bruno, carla, forced));
      const messaged = (await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, event.id))).map(
        (row) => row.personId,
      );
      expect(messaged).not.toContain(excluded.id);
    });

    it("doesn't overrule an admin's pick on a tie", async () => {
      const event = await createEvent(expiring);
      const { inimigo, amigolate, cheap, dear } = await addOptions(event.id);
      await answered(event.id, [inimigo], cheap);
      await answered(event.id, [inimigo], dear);
      await answered(event.id, [amigolate], cheap);
      await answered(event.id, [amigolate], dear);
      await setWinnerOverride(event.id, "variation", amigolate.id);
      await setWinnerOverride(event.id, "priceRange", dear.id);

      await sweep(NOW, () => 0);

      const after = await reloadEvent(event.id);
      expect(after.chosenVariationId).toBe(amigolate.id);
      expect(after.chosenPriceRangeId).toBe(dear.id);
    });
  });

  describe("ties", () => {
    async function tiedEvent() {
      const event = await createEvent(expiring);
      const options = await addOptions(event.id);
      const { inimigo, amigolate, cheap, middle, dear } = options;
      // Variation tied 2-2. Within Inimigo the price ties high, and within Amigolate it ties low.
      const inInimigo = [await answered(event.id, [inimigo], middle), await answered(event.id, [inimigo], dear)];
      const inAmigolate = [await answered(event.id, [amigolate], cheap), await answered(event.id, [amigolate], middle)];
      return { event, options, inInimigo, inAmigolate };
    }

    it("picks the Variation the rng points at, and persists it", async () => {
      const { event, options, inAmigolate, inInimigo } = await tiedEvent();

      await sweep(NOW, (below) => below - 1);

      const after = await reloadEvent(event.id);
      expect(after.stage).toBe("drawn");
      expect(after.chosenVariationId).toBe(options.amigolate.id);
      expectSingleLoop(await chainOf(event.id), ids(...inAmigolate));
      expect(await recipients(event.id, "left_out")).toEqual(ids(...inInimigo));
    });

    it("picks the lowest Price Range tied among who's in the picked Variation", async () => {
      const first = await tiedEvent();
      await sweep(NOW, () => 0);
      // Inimigo was picked, where only Até R$ 50 has no votes: 'middle' and 'dear' tie.
      const afterFirst = await reloadEvent(first.event.id);
      expect(afterFirst.chosenVariationId).toBe(first.options.inimigo.id);
      expect(afterFirst.chosenPriceRangeId).toBe(first.options.middle.id);

      const second = await tiedEvent();
      await sweep(NOW, (below) => below - 1);
      // Amigolate was picked, where 'cheap' and 'middle' tie.
      const afterSecond = await reloadEvent(second.event.id);
      expect(afterSecond.chosenVariationId).toBe(second.options.amigolate.id);
      expect(afterSecond.chosenPriceRangeId).toBe(second.options.cheap.id);
    });

    it("breaks a Price Range tie under a clear Variation", async () => {
      const event = await createEvent(expiring);
      const { inimigo, middle, dear } = await addOptions(event.id);
      await answered(event.id, [inimigo], dear);
      await answered(event.id, [inimigo], middle);

      await sweep();

      const after = await reloadEvent(event.id);
      expect(after.chosenVariationId).toBe(inimigo.id);
      expect(after.chosenPriceRangeId).toBe(middle.id);
    });

    it("keeps the stored overrides empty: the pick is frozen apart from them", async () => {
      const { event } = await tiedEvent();

      await sweep();

      const after = await reloadEvent(event.id);
      expect(after.variationOverrideId).toBeNull();
      expect(after.priceRangeOverrideId).toBeNull();
    });

    it("really is random between the tied Variations, without a test's rng", async () => {
      const picks = new Set<string>();
      for (let round = 0; round < 40 && picks.size < 2; round += 1) {
        const { event, options } = await tiedEvent();
        await sweep();
        const { chosenVariationId } = await reloadEvent(event.id);
        picks.add(chosenVariationId === options.inimigo.id ? "first" : "second");
        await resetDatabase();
      }
      expect(picks).toEqual(new Set(["first", "second"]));
    });
  });

  describe("when it can't draw", () => {
    async function expectBlocked(eventId: string, reason: string) {
      const after = await reloadEvent(eventId);
      expect(after.stage).toBe("closed");
      expect(after.autoDrawBlockedReason).toBe(reason);
      expect(after.chosenVariationId).toBeNull();
      expect(after.chosenPriceRangeId).toBeNull();
      expect(await chainOf(eventId)).toEqual([]);
      expect(await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId))).toEqual([]);
    }

    it("stays closed with a reason when fewer than 2 are eligible", async () => {
      const event = await createEvent(expiring);
      const { inimigo, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);

      expect(await sweep()).toEqual([]);

      await expectBlocked(event.id, "too_few_eligible");
    });

    it("stays closed with a reason when nobody voted, so there's no winner", async () => {
      const event = await createEvent(expiring);
      await addOptions(event.id);
      await addPerson(event.id);
      await addPerson(event.id);

      expect(await sweep()).toEqual([]);

      await expectBlocked(event.id, "no_variation");
    });

    it("stays closed with a reason when no price got a vote", async () => {
      const event = await createEvent(expiring);
      const { inimigo } = await addOptions(event.id);
      await setWinnerOverride(event.id, "variation", inimigo.id);
      await addPerson(event.id, { override: "include", nameOverride: "Ana" });
      await addPerson(event.id, { override: "include", nameOverride: "Bruno" });

      expect(await sweep()).toEqual([]);

      await expectBlocked(event.id, "no_price_range");
    });

    it("doesn't try again on later ticks, so the admin decides from there", async () => {
      const event = await createEvent(expiring);
      const { inimigo, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);
      await sweep();

      const late = await answered(event.id, [inimigo], middle);
      expect(late.id).toBeTruthy();
      expect(await runAutoDraws(LATER)).toEqual([]);

      expect((await reloadEvent(event.id)).stage).toBe("closed");
    });

    it("lets the admin draw by hand once it's fixed, which clears the reason", async () => {
      const event = await createEvent(expiring);
      const { inimigo, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);
      const forced = await addPerson(event.id, { panelName: "Bruno" });
      await sweep();

      await setPersonOverride(event.id, forced.id, "include", { name: "Bruno" });
      expect(await drawEvent(event.id, { now: LATER })).toEqual({ ok: true });

      const after = await reloadEvent(event.id);
      expect(after.stage).toBe("drawn");
      expect(after.autoDrawBlockedReason).toBeNull();
    });

    it("re-arms after a reopen: the next deadline tries again", async () => {
      const event = await createEvent(expiring);
      const { inimigo, middle } = await addOptions(event.id);
      await answered(event.id, [inimigo], middle);
      await sweep();
      const nextDeadline = new Date(NOW.getTime() + 60 * 60_000);
      expect(await reopenEvent(event.id, { deadlineAt: nextDeadline }, LATER)).toEqual({ ok: true });
      expect((await reloadEvent(event.id)).autoDrawBlockedReason).toBeNull();

      await answered(event.id, [inimigo], middle);

      expect(await sweep(nextDeadline)).toEqual([event.id]);
      expect((await reloadEvent(event.id)).stage).toBe("drawn");
    });

    it("one Event failing doesn't stop the others, and its error names nobody", async () => {
      const broken = await closedEvent(expiring);
      const fine = await closedEvent(expiring);
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      await db().execute(sql`
        create function refuse_draw() returns trigger language plpgsql as
        $$ begin raise exception 'draw is down'; end $$
      `);
      await db().execute(
        sql.raw(`
          create trigger refuse_draw before insert on draw_assignments
          for each row when (new.event_id = '${broken.event.id}') execute function refuse_draw()
        `),
      );

      try {
        expect(await sweep()).toEqual([fine.event.id]);
      } finally {
        await db().execute(sql`drop trigger refuse_draw on draw_assignments`);
        await db().execute(sql`drop function refuse_draw`);
      }

      expect((await reloadEvent(broken.event.id)).stage).toBe("closed");
      expect((await reloadEvent(broken.event.id)).autoDrawBlockedReason).toBeNull();
      const text = logged.mock.calls.flat().map(String).join(" ");
      expect(text).toContain(broken.event.id);
      for (const person of [broken.ana, broken.bruno, broken.carla, broken.forced]) expect(text).not.toContain(person.id);
      logged.mockRestore();

      // It heals by itself once the database works again.
      expect(await runAutoDraws(LATER)).toEqual([broken.event.id]);
    });
  });

  describe("races", () => {
    it("two overlapping ticks draw once", async () => {
      const { event } = await closedEvent(expiring);
      await closeExpiredEvents(NOW);

      const [first, second] = await Promise.all([runAutoDraws(NOW), runAutoDraws(NOW)]);

      expect([...first, ...second]).toEqual([event.id]);
      expect(await outboxOf(event.id, "result")).toHaveLength(4);
    });

    it("gives way to a reopen that got the lock first", async () => {
      const { event } = await closedEvent(expiring);
      await closeExpiredEvents(NOW);

      let drawing: Promise<string[]> | undefined;
      await db().transaction(async (tx) => {
        await lockEvent(tx, event.id);
        drawing = runAutoDraws(NOW);
        await untilBlockedOnLock();
        await tx
          .update(schema.events)
          .set({ stage: "collecting", closeReason: null, closedAt: null })
          .where(eq(schema.events.id, event.id));
      });

      expect(await drawing).toEqual([]);
      expect((await reloadEvent(event.id)).stage).toBe("collecting");
      expect(await chainOf(event.id)).toEqual([]);
    });

    it("gives way to the admin's button that got the lock first", async () => {
      const { event } = await closedEvent(expiring);
      await closeExpiredEvents(NOW);

      const [button, tick] = await Promise.all([drawEvent(event.id, { now: NOW }), runAutoDraws(NOW)]);

      expect(Number(button.ok) + tick.length).toBe(1);
      expect(await outboxOf(event.id, "result")).toHaveLength(4);
    });
  });
});
