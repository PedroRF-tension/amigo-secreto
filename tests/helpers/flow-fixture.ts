import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../../src/db";

const { events, people, priceRanges, variationVotes, variations } = schema;

let phone = 0;

export async function addPerson(eventId: string, overrides: Partial<typeof people.$inferInsert> = {}) {
  phone += 1;
  const digits = `5548990${String(phone).padStart(6, "0")}`;
  const [person] = await db()
    .insert(people)
    .values({
      eventId,
      phone: digits,
      phoneKey: `5548${digits.slice(-8)}`,
      flowToken: randomBytes(16).toString("base64url"),
      consentAt: new Date(),
      ...overrides,
    })
    .returning();
  return person;
}

/** An Event collecting answers, with two Variations, two Price Ranges and one person who hasn't opened the form. */
export async function collectingEvent(options: { priceRanges?: number } = {}) {
  const { priceRanges: rangeCount = 2 } = options;
  const [event] = await db()
    .insert(events)
    .values({ name: "Firma 2026", organizerName: "Pedro", stage: "collecting" })
    .returning();
  const vs = await db()
    .insert(variations)
    .values([
      { eventId: event.id, label: "Inimigo Secreto", position: 0 },
      { eventId: event.id, label: "Amigolate", position: 1 },
    ])
    .returning();
  const prs = await db()
    .insert(priceRanges)
    .values(
      ["Até R$ 50", "R$ 50 a R$ 100"]
        .slice(0, rangeCount)
        .map((label, position) => ({ eventId: event.id, label, position })),
    )
    .returning();
  const person = await addPerson(event.id);
  return { event, person, variations: vs, priceRanges: prs };
}

export async function readPerson(id: string) {
  const [person] = await db().select().from(people).where(eq(people.id, id));
  const votes = await db().select().from(variationVotes).where(eq(variationVotes.personId, id));
  return { ...person, votes: votes.map((v) => v.variationId).sort() };
}

export async function setStage(eventId: string, stage: "draft" | "collecting" | "closed" | "drawn") {
  await db().update(events).set({ stage }).where(eq(events.id, eventId));
}
