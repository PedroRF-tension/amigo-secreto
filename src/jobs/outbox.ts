import { asc, eq } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { db, schema } from "@/db";
import { whatsappConfig } from "@/whatsapp/config";
import { recentlyFailedWamids, sendOutboxMessage, settleFailedStatus } from "@/whatsapp/outbox-worker";
import { getMessagingPause } from "@/whatsapp/pause";
import { ensureQueue, getBoss } from "./boss";
import type { Sweep } from "./tick";

const { outboxMessages } = schema;

export const OUTBOX_QUEUE = "outbox";
const SWEEP_BATCH = 500;

/**
 * Asks for these rows to be sent. The row is the source of truth and the job is only a nudge, so a
 * failure here is logged rather than thrown: the sweep finds anything left queued within a minute.
 */
export async function enqueueOutbox(outboxIds: string[], delayMs = 0): Promise<void> {
  if (outboxIds.length === 0) return;
  try {
    const boss = await getBoss();
    await Promise.all(
      outboxIds.map((outboxId) =>
        boss.send(
          OUTBOX_QUEUE,
          { outboxId },
          // One waiting job per row, so the sweep can't stack jobs on top of a delayed retry.
          { singletonKey: outboxId, ...(delayMs > 0 ? { startAfter: new Date(Date.now() + delayMs) } : {}) },
        ),
      ),
    );
  } catch (error) {
    console.error("[outbox] enqueue failed, the sweep will retry:", (error as Error).message);
  }
}

export async function startOutboxWorker(boss: PgBoss): Promise<void> {
  // `stately` lets a job schedule its own retry while it's still active.
  await ensureQueue(boss, OUTBOX_QUEUE, { policy: "stately", retryLimit: 0, expireInSeconds: 60 });
  await boss.work<{ outboxId: string }>(
    OUTBOX_QUEUE,
    { localConcurrency: 3, pollingIntervalSeconds: 1 },
    async ([job]) => {
      const outcome = await sendOutboxMessage(job.data.outboxId);
      if (outcome.kind === "retry") await enqueueOutbox([job.data.outboxId], outcome.delayMs);
    },
  );
}

/**
 * Nudges everything queued, whoever inserted it. For a command that wrote outbox rows and wants them
 * sent now rather than at the next sweep. Rows with a delayed retry keep their delay.
 */
export async function enqueueQueued(): Promise<void> {
  if (!whatsappConfig() || (await getMessagingPause())) return;
  const queued = await db()
    .select({ id: outboxMessages.id })
    .from(outboxMessages)
    .where(eq(outboxMessages.state, "queued"))
    .orderBy(asc(outboxMessages.createdAt))
    .limit(SWEEP_BATCH);
  await enqueueOutbox(queued.map((row) => row.id));
}

/** Sends anything still queued and finishes what a crash interrupted. */
export const outboxSweep: Sweep = {
  name: "outbox",
  async run(now) {
    for (const wamid of await recentlyFailedWamids(now)) {
      const requeued = await settleFailedStatus(wamid);
      if (requeued && requeued.delayMs !== null) await enqueueOutbox([requeued.outboxId], requeued.delayMs);
    }
    await enqueueQueued();
  },
};
