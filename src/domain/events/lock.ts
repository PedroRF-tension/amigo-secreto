import { eq } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { failure, type Result } from "./rules";

/**
 * Takes the Event's row lock until the transaction ends, and returns the row as it stands behind that
 * lock. Everything that depends on the stage goes through it, so the lock order settles the races:
 * a submit against a close, a close against a reopen, an override against the draw.
 */
export async function lockEvent(tx: Tx, eventId: string) {
  const [event] = await tx.select().from(schema.events).where(eq(schema.events.id, eventId)).for("update");
  return event ?? null;
}

type LockedEvent = NonNullable<Awaited<ReturnType<typeof lockEvent>>>;

/**
 * Every command's transaction. Drizzle's error message spells out the query's parameters: phone numbers,
 * names, flow tokens, who drew whom. Whatever catches a throw from a command logs it (the tick, Next's server
 * actions), so only the error's name and the Postgres code get out, with no `cause` to carry the rest.
 */
export async function safeTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db().transaction(work);
  } catch (error) {
    const { name, code, cause } = error as Error & { code?: string; cause?: { code?: string } };
    throw new Error(`A transaction failed: ${name} (${cause?.code ?? code ?? "no code"})`);
  }
}

/** A whole command behind the lock, for the ones that answer the admin in words. */
export function withLockedEvent<T>(
  eventId: string,
  command: (tx: Tx, event: LockedEvent) => Promise<Result<T>>,
): Promise<Result<T>> {
  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    return event ? command(tx, event) : failure("Esse evento não existe mais.");
  });
}
