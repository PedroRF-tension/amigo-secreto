import { asc, eq, sql } from "drizzle-orm";
import { db, schema, type DbOrTx } from "@/db";
import type { GlobalCategory } from "./errors";

const { outboxMessages, systemFlags } = schema;

const PAUSE_FLAG = "messaging_paused";

export interface MessagingPause {
  code: number;
  category: GlobalCategory;
  since: string;
}

/** Set after a failure no retry can fix. Sends wait in the queue until the admin resumes. */
export async function getMessagingPause(from: DbOrTx = db()): Promise<MessagingPause | null> {
  const [flag] = await from.select().from(systemFlags).where(eq(systemFlags.key, PAUSE_FLAG)).limit(1);
  return (flag?.value as MessagingPause | undefined) ?? null;
}

export async function pauseMessaging(tx: DbOrTx, code: number, category: GlobalCategory): Promise<void> {
  const value: MessagingPause = { code, category, since: new Date().toISOString() };
  await tx
    .insert(systemFlags)
    .values({ key: PAUSE_FLAG, value })
    .onConflictDoUpdate({ target: systemFlags.key, set: { value: sql`excluded.value`, updatedAt: sql`now()` } });
}

/** Clears the pause and returns what's waiting, for the caller to enqueue. */
export async function resumeMessaging(): Promise<string[]> {
  await db().delete(systemFlags).where(eq(systemFlags.key, PAUSE_FLAG));
  const queued = await db()
    .select({ id: outboxMessages.id })
    .from(outboxMessages)
    .where(eq(outboxMessages.state, "queued"))
    .orderBy(asc(outboxMessages.createdAt));
  return queued.map((row) => row.id);
}
