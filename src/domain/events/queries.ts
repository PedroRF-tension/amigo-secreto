import "server-only";
import { asc, count, desc, eq } from "drizzle-orm";
import { db, schema } from "@/db";

const { events, people, priceRanges, variations } = schema;

export async function listEvents() {
  return db()
    .select({
      id: events.id,
      name: events.name,
      stage: events.stage,
      deadlineAt: events.deadlineAt,
      peopleCount: count(people.id),
    })
    .from(events)
    .leftJoin(people, eq(people.eventId, events.id))
    .groupBy(events.id)
    .orderBy(desc(events.createdAt));
}

export type EventListItem = Awaited<ReturnType<typeof listEvents>>[number];

export async function getEvent(id: string) {
  const [event] = await db().select().from(events).where(eq(events.id, id)).limit(1);
  return event ?? null;
}

export type EventRow = NonNullable<Awaited<ReturnType<typeof getEvent>>>;

export function listVariations(eventId: string) {
  return db().select().from(variations).where(eq(variations.eventId, eventId)).orderBy(asc(variations.position));
}

export function listPriceRanges(eventId: string) {
  return db().select().from(priceRanges).where(eq(priceRanges.eventId, eventId)).orderBy(asc(priceRanges.position));
}

export function listPeople(eventId: string) {
  return db().select().from(people).where(eq(people.eventId, eventId)).orderBy(asc(people.createdAt));
}
