import { randomInt } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { lockEvent, safeTransaction } from "@/domain/events/lock";
import { queueMessage } from "@/domain/outbox";
import { tally, type Tally } from "@/domain/tally";
import { loadTallySnapshot } from "@/domain/tally-snapshot";
import { whatsappConfig } from "@/whatsapp/config";
import { draw, type Rng } from "./chain";
import { drawBlocker, tallyWithTiesBroken, type DrawBlocker } from "./decision";

const { drawAssignments, events } = schema;

export const secureRng: Rng = (below) => randomInt(below);

export type DrawRefusal = DrawBlocker | "not_found" | "wrong_stage" | "whatsapp_not_configured";
export type DrawResult = { ok: true } | { ok: false; code: DrawRefusal };

/** Writes the Draw and what it causes, in the transaction holding the Event lock. */
async function commitDraw(tx: Tx, eventId: string, result: Tally, rng: Rng, now: Date): Promise<void> {
  const chain = draw(result.eligibleIds, rng);
  await tx.insert(drawAssignments).values(chain.map((pair) => ({ eventId, ...pair })));
  await tx
    .update(events)
    .set({
      stage: "drawn",
      drawnAt: now,
      chosenVariationId: result.variation.winnerId,
      chosenPriceRangeId: result.priceRange.winnerId,
      autoDrawBlockedReason: null,
      updatedAt: now,
    })
    .where(eq(events.id, eventId));

  // In the people's own order, never the chain's: sends follow the queue, and the panel shows them arriving.
  for (const personId of result.eligibleIds) await queueMessage(tx, { eventId, personId, kind: "result" });
  for (const personId of result.leftOutIds) await queueMessage(tx, { eventId, personId, kind: "left_out" });
}

/** "Sortear": the admin's button. Ties stay for the admin to settle: only the auto-draw breaks them. */
export async function drawEvent(
  eventId: string,
  { now = new Date(), rng = secureRng }: { now?: Date; rng?: Rng } = {},
): Promise<DrawResult> {
  if (!whatsappConfig()) return { ok: false, code: "whatsapp_not_configured" };

  return safeTransaction(async (tx): Promise<DrawResult> => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, code: "not_found" };
    if (event.stage !== "closed") return { ok: false, code: "wrong_stage" };

    const result = tally(await loadTallySnapshot(tx, event));
    const blocker = drawBlocker(result);
    if (blocker) return { ok: false, code: blocker };

    await commitDraw(tx, eventId, result, rng, now);
    return { ok: true };
  });
}

/** Closed by its deadline, with auto-draw on, and not already refused. A manual close always goes to review. */
const AWAITING_AUTO_DRAW = and(
  eq(events.stage, "closed"),
  eq(events.closeReason, "deadline"),
  eq(events.autoDraw, true),
  isNull(events.autoDrawBlockedReason),
);

async function autoDraw(eventId: string, now: Date, rng: Rng): Promise<boolean> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    // Whoever held the lock may have drawn or reopened it since the sweep looked.
    const stillWaiting =
      event?.stage === "closed" &&
      event.closeReason === "deadline" &&
      event.autoDraw &&
      event.autoDrawBlockedReason === null;
    if (!stillWaiting) return false;

    const result = tallyWithTiesBroken(await loadTallySnapshot(tx, event), rng);
    const blocker = drawBlocker(result);
    if (blocker) {
      await tx.update(events).set({ autoDrawBlockedReason: blocker, updatedAt: now }).where(eq(events.id, eventId));
      return false;
    }

    await commitDraw(tx, eventId, result, rng, now);
    return true;
  });
}

/**
 * The sweep after the deadline one. It finds its work in the database rather than from what that sweep
 * closed, so a crash between the two heals on the next tick. Without WhatsApp the Event just keeps waiting,
 * and the panel already says why.
 */
export async function runAutoDraws(now = new Date(), rng: Rng = secureRng): Promise<string[]> {
  if (!whatsappConfig()) return [];

  const waiting = await db().select({ id: events.id }).from(events).where(AWAITING_AUTO_DRAW);
  const drawn: string[] = [];
  for (const { id } of waiting) {
    try {
      if (await autoDraw(id, now, rng)) drawn.push(id);
    } catch (error) {
      console.error(`[auto-draw] ${id} failed:`, (error as Error).message);
    }
  }
  return drawn;
}
