import { z } from "zod";
import { db, schema } from "@/db";
import { enqueueOutbox } from "@/jobs/outbox";
import { settleFailedStatus } from "../outbox-worker";
import type { WebhookStatus } from "./payload";

const uuid = z.uuid();

/** Meta sends seconds as a string. A bad value shouldn't cost us the status. */
function occurredAt(timestamp: string): Date {
  const seconds = Number(timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
}

/**
 * Records a delivery status. Called for every status on this app's phone number, possibly before the
 * send response commits, more than once or out of order, so it only appends and never expects a row.
 * Settling runs even for a duplicate: if a crash stopped the first delivery here, Meta's retry finishes it.
 */
export async function handleStatus(status: WebhookStatus): Promise<void> {
  const error = status.errors?.[0];
  const callback = uuid.safeParse(status.biz_opaque_callback_data);

  await db()
    .insert(schema.messageStatuses)
    .values({
      wamid: status.id,
      outboxId: callback.success ? callback.data : null,
      status: status.status,
      errorCode: error?.code ?? null,
      errorTitle: error?.title ?? null,
      occurredAt: occurredAt(status.timestamp),
    })
    .onConflictDoNothing();

  if (status.status !== "failed") return;
  const requeued = await settleFailedStatus(status.id);
  if (requeued && requeued.delayMs !== null) await enqueueOutbox([requeued.outboxId], requeued.delayMs);
}
