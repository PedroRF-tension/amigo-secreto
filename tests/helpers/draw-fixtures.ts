import { and, eq } from "drizzle-orm";
import { expect } from "vitest";
import { db, schema } from "../../src/db";
import type { Assignment } from "../../src/domain/draw/chain";
import { setPersonOverride } from "../../src/domain/overrides";
import { addPerson, createEvent } from "./event-fixtures";

const { drawAssignments, outboxMessages, priceRanges, variationVotes, variations } = schema;

export async function addOptions(eventId: string) {
  const [inimigo, amigolate] = await db()
    .insert(variations)
    .values([
      { eventId, label: "Inimigo Secreto", position: 0 },
      { eventId, label: "Amigolate", position: 1 },
    ])
    .returning();
  const [cheap, middle, dear] = await db()
    .insert(priceRanges)
    .values([
      { eventId, label: "Até R$ 50", position: 0 },
      { eventId, label: "R$ 50 a R$ 100", position: 1 },
      { eventId, label: "R$ 100 a R$ 200", position: 2 },
    ])
    .returning();
  return { inimigo, amigolate, cheap, middle, dear };
}

export async function answered(
  eventId: string,
  ticks: { id: string }[],
  price: { id: string } | null,
  name = "Alguém",
  observation: string | null = null,
) {
  const person = await addPerson(eventId, {
    answerStatus: "participating",
    fullName: name,
    observation,
    priceVoteId: price?.id ?? null,
  });
  if (ticks.length) {
    await db()
      .insert(variationVotes)
      .values(ticks.map((tick) => ({ personId: person.id, variationId: tick.id })));
  }
  return person;
}

/** A closed Event with a clear winner, and someone in every other position. */
export async function closedEvent(values: Parameters<typeof createEvent>[0] = {}) {
  const event = await createEvent({ stage: "closed", closeReason: "manual", closedAt: new Date(), ...values });
  const options = await addOptions(event.id);
  const { inimigo, amigolate, middle, cheap } = options;
  return {
    event,
    options,
    ana: await answered(event.id, [inimigo], middle, "Ana", "Alergia a amendoim"),
    bruno: await answered(event.id, [inimigo, amigolate], middle, "Bruno"),
    carla: await answered(event.id, [inimigo], cheap, "Carla", "Não como glúten"),
    leftOut: await answered(event.id, [amigolate], cheap, "Fora"),
    silent: await addPerson(event.id, { panelName: "Sem resposta" }),
    excluded: await answered(event.id, [inimigo], middle, "Excluída").then(async (person) => {
      await setPersonOverride(event.id, person.id, "exclude");
      return person;
    }),
    forced: await addPerson(event.id, { override: "include", nameOverride: "Incluída" }),
  };
}

export const chainOf = (eventId: string): Promise<Assignment[]> =>
  db()
    .select({ giverId: drawAssignments.giverId, receiverId: drawAssignments.receiverId })
    .from(drawAssignments)
    .where(eq(drawAssignments.eventId, eventId));

export const outboxOf = (eventId: string, kind: "result" | "left_out" | "update") =>
  db()
    .select()
    .from(outboxMessages)
    .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.kind, kind)));

export const recipients = async (eventId: string, kind: "result" | "left_out" | "update") =>
  (await outboxOf(eventId, kind)).map((row) => row.personId).sort();

export const ids = (...people: { id: string }[]) => people.map((person) => person.id).sort();

/** Walks the loop: everyone is reached exactly when there are no separate subgroups. */
export function expectSingleLoop(chain: Assignment[], members: string[]) {
  const receiverOf = new Map(chain.map((pair) => [pair.giverId, pair.receiverId]));
  const visited = new Set<string>();
  for (let at = members[0]; !visited.has(at); at = receiverOf.get(at) as string) visited.add(at);
  expect([...visited].sort()).toEqual([...members].sort());
  expect(chain).toHaveLength(members.length);
}
