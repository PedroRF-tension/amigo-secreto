import { sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { closeExpiredEvents } from "@/domain/close";
import { runAutoDraws } from "@/domain/draw/run";
import { pruneInboundMessages } from "@/domain/people/join";
import { pruneFlowTraces } from "@/whatsapp/traces";
import { answerConfirmationSweep } from "./answer-confirmations";
import { outboxSweep } from "./outbox";

export const LAST_TICK_FLAG = "last_tick_at";

/** A sweep fixes what it finds in the database, so a missed tick heals itself on the next one. */
export type Sweep = { name: string; run: (now: Date) => Promise<void> };

/**
 * Add new sweeps here. One failing doesn't stop the others. The order matters: what the deadline closes
 * the auto-draw picks up, and what the auto-draw queues the outbox sends, all in the same tick.
 */
const SWEEPS: Sweep[] = [
  { name: "close-expired-events", run: (now) => closeExpiredEvents(now).then(() => {}) },
  { name: "auto-draw", run: (now) => runAutoDraws(now).then(() => {}) },
  outboxSweep,
  answerConfirmationSweep,
  { name: "prune-flow-traces", run: pruneFlowTraces },
  { name: "prune-inbound-messages", run: pruneInboundMessages },
];

export async function runTick(now = new Date(), sweeps: Sweep[] = SWEEPS): Promise<void> {
  const { systemFlags } = schema;
  await db()
    .insert(systemFlags)
    .values({ key: LAST_TICK_FLAG, value: now.toISOString() })
    .onConflictDoUpdate({
      target: systemFlags.key,
      set: { value: sql`excluded.value`, updatedAt: sql`now()` },
    });

  for (const sweep of sweeps) {
    try {
      await sweep.run(now);
    } catch (error) {
      console.error(`[tick] ${sweep.name} failed:`, (error as Error).message);
    }
  }
}
