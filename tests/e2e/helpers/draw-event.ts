import { expect, type Page } from "@playwright/test";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../../src/db";

const { drawAssignments, events, outboxMessages, people, priceRanges, variationVotes, variations } = schema;

const KEY = process.env.ADMIN_KEY ?? "";

let phoneCounter = Math.floor(Date.now() / 1000) % 1_000_000;

export interface CrewMember {
  name: string;
  /** Indexes into the Variations: Inimigo Secreto, Amigolate. */
  ticks?: number[];
  /** Index into the Price Ranges. */
  price?: number;
  observation?: string;
  answer?: "none" | "participating";
}

export type SeededPerson = { id: string; phone: string; name: string };

/** A real Event in the database, as if the form had run: the answers are what the draw reads. */
export async function seedEvent(
  name: string,
  crew: CrewMember[],
  values: Partial<typeof events.$inferInsert> = {},
): Promise<{ eventId: string; people: SeededPerson[] }> {
  const [event] = await db()
    .insert(events)
    .values({
      name,
      organizerName: "Pedro",
      stage: "closed",
      closeReason: "manual",
      closedAt: new Date(),
      invitesSentAt: new Date(),
      ...values,
    })
    .returning();
  const variationRows = await db()
    .insert(variations)
    .values(["Inimigo Secreto", "Amigolate"].map((label, position) => ({ eventId: event.id, label, position })))
    .returning();
  const priceRows = await db()
    .insert(priceRanges)
    .values(["Até R$ 50", "R$ 50 a R$ 100"].map((label, position) => ({ eventId: event.id, label, position })))
    .returning();

  const seeded: SeededPerson[] = [];
  for (const person of crew) {
    phoneCounter += 1;
    const phone = `5548991${String(phoneCounter).padStart(6, "0")}`;
    const answer = person.answer ?? "participating";
    const [row] = await db()
      .insert(people)
      .values({
        eventId: event.id,
        phone,
        phoneKey: `5548${phone.slice(-8)}`,
        flowToken: `e2e-draw-${phoneCounter}-${event.id}`,
        fullName: answer === "none" ? null : person.name,
        panelName: answer === "none" ? person.name : null,
        answerStatus: answer,
        answeredAt: answer === "none" ? null : new Date(),
        observation: person.observation ?? null,
        priceVoteId: person.price === undefined ? null : priceRows[person.price].id,
        consentAt: new Date(),
      })
      .returning();
    seeded.push({ id: row.id, phone, name: person.name });
    if (person.ticks?.length) {
      await db()
        .insert(variationVotes)
        .values(person.ticks.map((tick) => ({ personId: row.id, variationId: variationRows[tick].id })));
    }
  }
  return { eventId: event.id, people: seeded };
}

/** Six in the loop with a clear winner, plus one of everyone who shouldn't be. */
export const FULL_CREW: CrewMember[] = [
  { name: "Ana Souza", ticks: [0], price: 0, observation: "Alergia a amendoim" },
  { name: "Bruno Lima", ticks: [0, 1], price: 0 },
  { name: "Carla Dias", ticks: [0], price: 0, observation: "Não como glúten" },
  { name: "Diego Alves", ticks: [0], price: 1 },
  { name: "Elisa Rocha", ticks: [0], price: 0 },
  { name: "Fábio Nunes", ticks: [0], price: 1 },
  { name: "Gabi Prado", ticks: [1], price: 1 },
  { name: "Iara Melo", answer: "none" },
];

export async function logIn(page: Page): Promise<void> {
  // These tests log in more often than the key's rate limit allows.
  await db().execute(sql`truncate rate_limits`);
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
}

export const chainOf = (eventId: string) =>
  db()
    .select({ giverId: drawAssignments.giverId, receiverId: drawAssignments.receiverId })
    .from(drawAssignments)
    .where(eq(drawAssignments.eventId, eventId));

export const updatesOf = async (eventId: string) =>
  (await db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId))).filter(
    (row) => row.kind === "update",
  );

export async function deleteEvent(eventId: string): Promise<void> {
  await db().delete(people).where(eq(people.eventId, eventId));
  await db().delete(events).where(eq(events.id, eventId));
}
