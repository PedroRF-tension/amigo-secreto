import { schema, type DbOrTx } from "@/db";

export type MessageKind = (typeof schema.messageKind.enumValues)[number];

/**
 * Records a message we mean to send. Call it inside the transaction of the state change that causes
 * it, so the two can't come apart. Parameters are computed at send time and never stored here.
 * Issue #3's worker does the sending and picks up anything left queued.
 */
export async function queueMessage(
  tx: DbOrTx,
  message: { eventId: string; personId: string; kind: MessageKind },
): Promise<string> {
  const [row] = await tx.insert(schema.outboxMessages).values(message).returning({ id: schema.outboxMessages.id });
  return row.id;
}
