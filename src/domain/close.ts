import { and, eq, lte } from "drizzle-orm";
import { db, schema } from "@/db";
import { lockEvent, safeTransaction } from "./events/lock";

const { events } = schema;

export type CloseResult = { ok: true } | { ok: false; code: "not_found" | "not_collecting" };

/** The admin's button. A manual close always goes to review: only the deadline path auto-draws. */
export async function closeEvent(eventId: string, now = new Date()): Promise<CloseResult> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, code: "not_found" };
    if (event.stage !== "collecting") return { ok: false, code: "not_collecting" };

    await tx
      .update(events)
      .set({ stage: "closed", closedAt: now, closeReason: "manual", updatedAt: now })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}

export type ReopenResult = { ok: true } | { ok: false; code: "not_found" | "not_closed" | "deadline_not_future" };

/**
 * Allowed any time before the draw, however the Event closed. The deadline must be future or empty, or
 * the next sweep would close it straight away. Overrides stay, and old form buttons work again.
 */
export async function reopenEvent(
  eventId: string,
  { deadlineAt }: { deadlineAt: Date | null },
  now = new Date(),
): Promise<ReopenResult> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, code: "not_found" };
    if (event.stage !== "closed") return { ok: false, code: "not_closed" };
    if (deadlineAt && deadlineAt <= now) return { ok: false, code: "deadline_not_future" };

    await tx
      .update(events)
      .set({
        stage: "collecting",
        deadlineAt,
        // Auto-draw needs a deadline.
        autoDraw: deadlineAt === null ? false : event.autoDraw,
        closedAt: null,
        closeReason: null,
        autoDrawBlockedReason: null,
        updatedAt: now,
      })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}

/**
 * The deadline sweep. It reads the deadline fresh on every tick, so an edit needs no rescheduling and a
 * missed tick heals on the next one. The UPDATE takes each Event's row lock and Postgres rechecks the
 * WHERE after waiting for it, so a deadline edit or an answer holding the lock settles first.
 */
export async function closeExpiredEvents(now = new Date()): Promise<string[]> {
  const closed = await db()
    .update(events)
    .set({ stage: "closed", closedAt: now, closeReason: "deadline", updatedAt: now })
    .where(and(eq(events.stage, "collecting"), lte(events.deadlineAt, now)))
    .returning({ id: events.id });
  return closed.map((event) => event.id);
}
