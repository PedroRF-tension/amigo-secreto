import { or, inArray, type SQL } from "drizzle-orm";
import { schema, type Tx } from "@/db";

const { messageStatuses, outboxMessages } = schema;

/**
 * Statuses have no foreign key by design, so nothing cascades to them. Call this before deleting the
 * outbox rows matching `messages`: it matches by outbox ID and by wamid, since a status that beat the
 * send response has only the wamid.
 */
export async function deleteStatusesOf(tx: Tx, messages: SQL): Promise<void> {
  await tx
    .delete(messageStatuses)
    .where(
      or(
        inArray(messageStatuses.outboxId, tx.select({ id: outboxMessages.id }).from(outboxMessages).where(messages)),
        inArray(messageStatuses.wamid, tx.select({ wamid: outboxMessages.wamid }).from(outboxMessages).where(messages)),
      ),
    );
}
