import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../src/db";

const { events, people } = schema;

export async function createEvent(values: Partial<typeof events.$inferInsert> = {}) {
  const [event] = await db()
    .insert(events)
    .values({ name: "Evento de teste", organizerName: "Pedro", stage: "collecting", ...values })
    .returning();
  return event;
}

export async function reloadEvent(id: string) {
  const [event] = await db().select().from(events).where(eq(events.id, id));
  return event;
}

let nextPhone = 0;

export async function addPerson(eventId: string, values: Partial<typeof people.$inferInsert> = {}) {
  const suffix = String((nextPhone += 1)).padStart(8, "0");
  const [person] = await db()
    .insert(people)
    .values({
      eventId,
      phone: `55489${suffix}`,
      phoneKey: `5548${suffix}`,
      flowToken: randomBytes(16).toString("base64url"),
      consentAt: new Date(),
      ...values,
    })
    .returning();
  return person;
}

export async function reloadPerson(id: string) {
  const [person] = await db().select().from(people).where(eq(people.id, id));
  return person;
}

/** Resolves once some other connection is really stuck behind a row lock, so race tests don't sleep. */
export async function untilBlockedOnLock(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await db().execute(
      sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if (rows.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Nothing ever blocked on the lock");
}
