import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { closeEvent, closeExpiredEvents, reopenEvent, type CloseResult, type ReopenResult } from "../src/domain/close";
import { lockEvent } from "../src/domain/events/lock";
import { runTick } from "../src/jobs/tick";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, reloadEvent, reloadPerson, untilBlockedOnLock } from "./helpers/event-fixtures";

const NOW = new Date("2026-12-20T12:00:00Z");

describe("closeEvent, the admin's button", () => {
  beforeEach(resetDatabase);

  it("moves a collecting Event to closed, marked as manual", async () => {
    const event = await createEvent();

    expect(await closeEvent(event.id, NOW)).toEqual({ ok: true });

    const closed = await reloadEvent(event.id);
    expect(closed.stage).toBe("closed");
    expect(closed.closeReason).toBe("manual");
    expect(closed.closedAt).toEqual(NOW);
  });

  it("always goes to review, even with auto-draw on", async () => {
    const event = await createEvent({ autoDraw: true, deadlineAt: new Date(NOW.getTime() + 60_000) });

    await closeEvent(event.id, NOW);

    const closed = await reloadEvent(event.id);
    expect(closed.stage).toBe("closed");
    expect(closed.closeReason).toBe("manual");
    expect(closed.drawnAt).toBeNull();
  });

  it.each(["draft", "closed", "drawn"] as const)("refuses an Event in %s and leaves it alone", async (stage) => {
    const event = await createEvent({ stage });

    expect(await closeEvent(event.id, NOW)).toEqual({ ok: false, code: "not_collecting" });

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe(stage);
    expect(after.closedAt).toBeNull();
  });

  it("reports an Event that doesn't exist", async () => {
    expect(await closeEvent("00000000-0000-4000-8000-000000000000", NOW)).toEqual({ ok: false, code: "not_found" });
  });

  it("waits behind whoever holds the Event lock, so a submit racing a close lands first", async () => {
    const event = await createEvent();
    const person = await addPerson(event.id);

    let closing: Promise<CloseResult> | undefined;
    await db().transaction(async (tx) => {
      await lockEvent(tx, event.id);
      closing = closeEvent(event.id, NOW);
      await untilBlockedOnLock();
      // What #4's answer commit does: it saw `collecting`, so its answer stands.
      await tx.update(schema.people).set({ answerStatus: "participating" }).where(eq(schema.people.id, person.id));
    });

    expect(await closing).toEqual({ ok: true });
    expect((await reloadEvent(event.id)).stage).toBe("closed");
    expect((await reloadPerson(person.id)).answerStatus).toBe("participating");
  });

  it("lets only one of two racing closes win", async () => {
    const event = await createEvent();

    const results = await Promise.all([closeEvent(event.id, NOW), closeEvent(event.id, NOW)]);

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, code: "not_collecting" }]);
  });
});

describe("closeExpiredEvents, the deadline sweep", () => {
  beforeEach(resetDatabase);

  const BEFORE = new Date(NOW.getTime() - 60_000);
  const AFTER = new Date(NOW.getTime() + 60_000);

  it("closes a collecting Event past its deadline, marked as deadline", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });

    expect(await closeExpiredEvents(NOW)).toEqual([event.id]);

    const closed = await reloadEvent(event.id);
    expect(closed.stage).toBe("closed");
    expect(closed.closeReason).toBe("deadline");
    expect(closed.closedAt).toEqual(NOW);
  });

  it("closes an Event at the exact moment of its deadline", async () => {
    const event = await createEvent({ deadlineAt: NOW });

    expect(await closeExpiredEvents(NOW)).toEqual([event.id]);
  });

  it("leaves a future deadline and no deadline alone", async () => {
    const future = await createEvent({ deadlineAt: AFTER });
    const none = await createEvent({ deadlineAt: null });

    expect(await closeExpiredEvents(NOW)).toEqual([]);

    expect((await reloadEvent(future.id)).stage).toBe("collecting");
    expect((await reloadEvent(none.id)).stage).toBe("collecting");
  });

  it.each(["draft", "closed", "drawn"] as const)("doesn't touch an Event in %s", async (stage) => {
    const event = await createEvent({ stage, deadlineAt: BEFORE });

    expect(await closeExpiredEvents(NOW)).toEqual([]);

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe(stage);
    expect(after.closeReason).toBeNull();
  });

  it("heals missed ticks: a deadline long gone closes on the next tick", async () => {
    const hoursAgo = new Date(NOW.getTime() - 6 * 60 * 60_000);
    const event = await createEvent({ deadlineAt: hoursAgo });

    await closeExpiredEvents(NOW);

    const closed = await reloadEvent(event.id);
    expect(closed.stage).toBe("closed");
    expect(closed.deadlineAt).toEqual(hoursAgo);
    expect(closed.closedAt).toEqual(NOW);
  });

  it("does nothing more on later ticks", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });
    await closeExpiredEvents(NOW);

    expect(await closeExpiredEvents(AFTER)).toEqual([]);

    expect((await reloadEvent(event.id)).closedAt).toEqual(NOW);
  });

  it("follows deadline edits, with nothing to reschedule", async () => {
    const postponed = await createEvent({ deadlineAt: BEFORE });
    const cleared = await createEvent({ deadlineAt: BEFORE });
    const broughtForward = await createEvent({ deadlineAt: new Date(NOW.getTime() + 24 * 60 * 60_000) });
    await setDeadline(postponed.id, AFTER);
    await setDeadline(cleared.id, null);
    await setDeadline(broughtForward.id, BEFORE);

    expect(await closeExpiredEvents(NOW)).toEqual([broughtForward.id]);

    expect(await closeExpiredEvents(AFTER)).toEqual([postponed.id]);
    expect((await reloadEvent(cleared.id)).stage).toBe("collecting");
  });

  it("gives way to a deadline edit it was waiting behind", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });

    let sweeping: Promise<string[]> | undefined;
    await db().transaction(async (tx) => {
      await lockEvent(tx, event.id);
      sweeping = closeExpiredEvents(NOW);
      await untilBlockedOnLock();
      await tx.update(schema.events).set({ deadlineAt: AFTER }).where(eq(schema.events.id, event.id));
    });

    expect(await sweeping).toEqual([]);
    expect((await reloadEvent(event.id)).stage).toBe("collecting");
  });

  it("waits behind whoever holds the Event lock, so a submit racing the deadline lands first", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });

    let sweeping: Promise<string[]> | undefined;
    await db().transaction(async (tx) => {
      await lockEvent(tx, event.id);
      sweeping = closeExpiredEvents(NOW);
      await untilBlockedOnLock();
    });

    expect(await sweeping).toEqual([event.id]);
  });

  it("doesn't overwrite a manual close that got there first", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });

    await closeEvent(event.id, BEFORE);
    await closeExpiredEvents(NOW);

    const closed = await reloadEvent(event.id);
    expect(closed.closeReason).toBe("manual");
    expect(closed.closedAt).toEqual(BEFORE);
  });

  it("runs on the minute tick", async () => {
    const event = await createEvent({ deadlineAt: BEFORE });

    await runTick(NOW);

    expect((await reloadEvent(event.id)).stage).toBe("closed");
  });
});

describe("reopenEvent", () => {
  beforeEach(resetDatabase);

  const PAST = new Date(NOW.getTime() - 60_000);
  const FUTURE = new Date(NOW.getTime() + 60_000);

  function closedEvent(values: Partial<typeof schema.events.$inferInsert> = {}) {
    return createEvent({ stage: "closed", closedAt: PAST, closeReason: "deadline", deadlineAt: PAST, ...values });
  }

  it("moves a closed Event back to collecting with a future deadline, forgetting the close", async () => {
    const event = await closedEvent({ autoDrawBlockedReason: "Empate sem escolha" });

    expect(await reopenEvent(event.id, { deadlineAt: FUTURE }, NOW)).toEqual({ ok: true });

    const reopened = await reloadEvent(event.id);
    expect(reopened.stage).toBe("collecting");
    expect(reopened.deadlineAt).toEqual(FUTURE);
    expect(reopened.closedAt).toBeNull();
    expect(reopened.closeReason).toBeNull();
    expect(reopened.autoDrawBlockedReason).toBeNull();
  });

  it("accepts an empty deadline", async () => {
    const event = await closedEvent();

    expect(await reopenEvent(event.id, { deadlineAt: null }, NOW)).toEqual({ ok: true });

    const reopened = await reloadEvent(event.id);
    expect(reopened.stage).toBe("collecting");
    expect(reopened.deadlineAt).toBeNull();
  });

  it("turns auto-draw off with an empty deadline, because auto-draw needs one", async () => {
    const event = await closedEvent({ autoDraw: true });

    await reopenEvent(event.id, { deadlineAt: null }, NOW);

    expect((await reloadEvent(event.id)).autoDraw).toBe(false);
  });

  it("keeps auto-draw on with a future deadline", async () => {
    const event = await closedEvent({ autoDraw: true });

    await reopenEvent(event.id, { deadlineAt: FUTURE }, NOW);

    expect((await reloadEvent(event.id)).autoDraw).toBe(true);
  });

  it.each([
    ["in the past", PAST],
    ["at this very moment", NOW],
  ])("refuses a deadline %s and leaves the Event closed", async (_label, deadlineAt) => {
    const event = await closedEvent();

    expect(await reopenEvent(event.id, { deadlineAt }, NOW)).toEqual({ ok: false, code: "deadline_not_future" });

    const after = await reloadEvent(event.id);
    expect(after.stage).toBe("closed");
    expect(after.deadlineAt).toEqual(PAST);
    expect(after.closedAt).toEqual(PAST);
  });

  it("reopens an Event closed by the button as well as by the deadline", async () => {
    const event = await closedEvent({ closeReason: "manual" });

    expect(await reopenEvent(event.id, { deadlineAt: null }, NOW)).toEqual({ ok: true });
  });

  it.each(["draft", "collecting", "drawn"] as const)("refuses an Event in %s", async (stage) => {
    const event = await createEvent({ stage });

    expect(await reopenEvent(event.id, { deadlineAt: null }, NOW)).toEqual({ ok: false, code: "not_closed" });

    expect((await reloadEvent(event.id)).stage).toBe(stage);
  });

  it("reports an Event that doesn't exist", async () => {
    expect(await reopenEvent("00000000-0000-4000-8000-000000000000", { deadlineAt: null }, NOW)).toEqual({
      ok: false,
      code: "not_found",
    });
  });

  it("isn't closed again by the sweep until the new deadline passes", async () => {
    const event = await closedEvent();
    await reopenEvent(event.id, { deadlineAt: FUTURE }, NOW);

    expect(await closeExpiredEvents(NOW)).toEqual([]);
    expect((await reloadEvent(event.id)).stage).toBe("collecting");

    expect(await closeExpiredEvents(FUTURE)).toEqual([event.id]);
    const closedAgain = await reloadEvent(event.id);
    expect(closedAgain.stage).toBe("closed");
    expect(closedAgain.closeReason).toBe("deadline");
    expect(closedAgain.closedAt).toEqual(FUTURE);
  });

  it("is never closed by the sweep with an empty deadline", async () => {
    const event = await closedEvent();
    await reopenEvent(event.id, { deadlineAt: null }, NOW);

    expect(await closeExpiredEvents(new Date(NOW.getTime() + 365 * 24 * 60 * 60_000))).toEqual([]);
  });

  it("gives way to a draw it was waiting behind", async () => {
    const event = await closedEvent();

    let reopening: Promise<ReopenResult> | undefined;
    await db().transaction(async (tx) => {
      await lockEvent(tx, event.id);
      reopening = reopenEvent(event.id, { deadlineAt: FUTURE }, NOW);
      await untilBlockedOnLock();
      await tx.update(schema.events).set({ stage: "drawn" }).where(eq(schema.events.id, event.id));
    });

    expect(await reopening).toEqual({ ok: false, code: "not_closed" });
    expect((await reloadEvent(event.id)).stage).toBe("drawn");
  });
});

function setDeadline(id: string, deadlineAt: Date | null) {
  return db().update(schema.events).set({ deadlineAt }).where(eq(schema.events.id, id));
}
