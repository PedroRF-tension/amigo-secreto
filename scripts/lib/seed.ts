import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { schema, type DbOrTx } from "../../src/db";

const { drawAssignments, events, messageStatuses, outboxMessages, people, priceRanges, variationVotes, variations } =
  schema;

const VARIATIONS = ["Inimigo Secreto", "Amigolate"];
const PRICE_RANGES = ["Até R$ 50", "R$ 50 a R$ 100", "R$ 100 a R$ 200"];

type Answer = "none" | "participating";

interface SeedPerson {
  name?: string;
  answer: Answer;
  /** Indexes into VARIATIONS. */
  ticks?: number[];
  /** Index into PRICE_RANGES. */
  price?: number;
  observation?: string;
  override?: "include" | "exclude";
  /** The name the admin typed on a forced include. */
  nameOverride?: string;
}

const CREW: SeedPerson[] = [
  { name: "Ana Souza", answer: "participating", ticks: [0, 1], price: 1, observation: "Alergia a amendoim" },
  { name: "Bruno Lima", answer: "participating", ticks: [0], price: 1 },
  { name: "Carla Dias", answer: "participating", ticks: [1], price: 0, observation: "Não como glúten" },
  { name: "Diego Alves", answer: "participating", ticks: [0, 1], price: 2 },
  { name: "Elisa Rocha", answer: "none" },
  { answer: "none" },
];

/** A clear winning Variation, a tied Price Range among those who ticked it, and someone with no name. */
const PRICE_TIE_CREW: SeedPerson[] = [
  { name: "Fábio Nunes", answer: "participating", ticks: [0], price: 0 },
  { name: "Gabi Prado", answer: "participating", ticks: [0, 1], price: 1 },
  { name: "Heitor Reis", answer: "participating", ticks: [0], price: 0 },
  { name: "Iara Melo", answer: "participating", ticks: [0], price: 1 },
  { name: "João Pires", answer: "participating", ticks: [1], price: 2 },
  { name: "Karen Sales", answer: "none" },
  { answer: "none" },
];

/** The picks disagree with the votes, and two people are overridden. */
const OVERRIDDEN_CREW: SeedPerson[] = [
  { name: "Lia Campos", answer: "participating", ticks: [0], price: 1 },
  { name: "Marcos Vaz", answer: "participating", ticks: [0], price: 1 },
  { name: "Nina Teles", answer: "participating", ticks: [0, 1], price: 0 },
  { name: "Otávio Luz", answer: "participating", ticks: [1], price: 2 },
  { name: "Paula Reis", answer: "participating", ticks: [0, 1], price: 2, override: "exclude" },
  { answer: "none", override: "include", nameOverride: "Quim Barros" },
  { answer: "none", override: "include", nameOverride: "Tia Rosa" },
];

async function createEvent(
  tx: DbOrTx,
  name: string,
  stage: "draft" | "collecting" | "closed" | "drawn",
  crew: SeedPerson[],
  index: number,
  picks: { variation?: number; price?: number } = {},
) {
  const now = Date.now();
  const inviteSent = stage !== "draft";
  const [event] = await tx
    .insert(events)
    .values({
      name,
      organizerName: "Pedro",
      stage,
      // No seed auto-draws: left running past this deadline, the form closes and waits for review.
      deadlineAt: stage === "collecting" ? new Date(now + 7 * 24 * 60 * 60_000) : null,
      invitesSentAt: inviteSent ? new Date(now - 3 * 24 * 60 * 60_000) : null,
      closedAt: stage === "closed" || stage === "drawn" ? new Date(now - 24 * 60 * 60_000) : null,
      closeReason: stage === "closed" || stage === "drawn" ? "manual" : null,
      drawnAt: stage === "drawn" ? new Date(now - 60 * 60_000) : null,
    })
    .returning();

  const variationRows = await tx
    .insert(variations)
    .values(VARIATIONS.map((label, position) => ({ eventId: event.id, label, position })))
    .returning();
  const priceRows = await tx
    .insert(priceRanges)
    .values(PRICE_RANGES.map((label, position) => ({ eventId: event.id, label, position })))
    .returning();

  const created = [];
  for (const [i, person] of crew.entries()) {
    const answered = inviteSent && person.answer !== "none";
    // Numbers in a range no real phone uses, so seeds can never message anyone.
    const phone = `554899000${String(index).padStart(2, "0")}${String(i).padStart(2, "0")}`;
    const [row] = await tx
      .insert(people)
      .values({
        eventId: event.id,
        phone,
        phoneKey: `5548${phone.slice(-8)}`,
        flowToken: randomBytes(32).toString("base64url"),
        panelName: answered ? null : (person.name ?? null),
        fullName: answered ? (person.name ?? null) : null,
        observation: answered ? (person.observation ?? null) : null,
        answerStatus: answered ? person.answer : "none",
        answeredAt: answered ? new Date(now - 2 * 24 * 60 * 60_000) : null,
        openedAt: answered ? new Date(now - 2 * 24 * 60 * 60_000) : null,
        confirmationSentAt: answered ? new Date(now - 2 * 24 * 60 * 60_000) : null,
        priceVoteId: answered && person.price !== undefined ? priceRows[person.price].id : null,
        override: person.override ?? null,
        nameOverride: person.nameOverride ?? null,
        consentAt: new Date(now - 4 * 24 * 60 * 60_000),
      })
      .returning();
    created.push(row);
    if (answered && person.ticks?.length) {
      await tx
        .insert(variationVotes)
        .values(person.ticks.map((t) => ({ personId: row.id, variationId: variationRows[t].id })));
    }
  }

  if (picks.variation !== undefined || picks.price !== undefined) {
    await tx
      .update(events)
      .set({
        variationOverrideId: picks.variation !== undefined ? variationRows[picks.variation].id : null,
        priceRangeOverrideId: picks.price !== undefined ? priceRows[picks.price].id : null,
      })
      .where(eq(events.id, event.id));
  }

  if (stage === "drawn") {
    // Whoever ticked the first Variation is in the loop, and whoever answered without ticking it is left out.
    const answeredCrew = created.filter((p) => p.answerStatus === "participating");
    const circle = created.filter((p, i) => p.answerStatus === "participating" && crew[i].ticks?.includes(0));
    await tx
      .update(events)
      .set({ chosenVariationId: variationRows[0].id, chosenPriceRangeId: priceRows[1].id })
      .where(eq(events.id, event.id));
    await tx.insert(drawAssignments).values(
      circle.map((giver, i) => ({
        eventId: event.id,
        giverId: giver.id,
        receiverId: circle[(i + 1) % circle.length].id,
      })),
    );
    await seedDelivery(tx, event.id, circle, answeredCrew.filter((p) => !circle.includes(p)));
  }
  return event;
}

/** Already sent, so nothing here ever reaches the queue: only the statuses a panel would be showing. */
async function seedDelivery(tx: DbOrTx, eventId: string, circle: { id: string }[], leftOut: { id: string }[]) {
  const statusesInTurn: { status: string; errorCode?: number }[][] = [
    [{ status: "sent" }, { status: "delivered" }, { status: "read" }],
    [{ status: "sent" }, { status: "delivered" }],
    [{ status: "sent" }, { status: "failed", errorCode: 131026 }],
  ];
  const sends = [
    ...circle.map((person) => ({ personId: person.id, kind: "result" as const })),
    ...leftOut.map((person) => ({ personId: person.id, kind: "left_out" as const })),
  ];
  for (const [index, send] of sends.entries()) {
    const wamid = `wamid.seed.${randomUUID()}`;
    const sentAt = new Date(Date.now() - 60 * 60_000);
    const [row] = await tx
      .insert(outboxMessages)
      .values({ eventId, ...send, state: "sent", wamid, attempts: 1, sentAt })
      .returning({ id: outboxMessages.id });
    const statuses = statusesInTurn[index % statusesInTurn.length];
    await tx.insert(messageStatuses).values(
      statuses.map(({ status, errorCode }) => ({
        wamid,
        outboxId: row.id,
        status,
        errorCode: errorCode ?? null,
        occurredAt: sentAt,
      })),
    );
  }
}

/** One Event in every stage, with People in every answer state, plus the Tally cases worth looking at. */
export async function seedEvents(db: DbOrTx) {
  return {
    draft: await createEvent(db, "Natal da família", "draft", CREW.slice(0, 2), 1),
    collecting: await createEvent(db, "Firma 2026", "collecting", CREW, 2),
    // CREW ticks both Variations equally, so this one is a Variation tie.
    closed: await createEvent(db, "Amigos da faculdade", "closed", CREW, 3),
    drawn: await createEvent(db, "Natal 2025", "drawn", CREW, 4),
    priceTie: await createEvent(db, "Churrasco da turma", "closed", PRICE_TIE_CREW, 5),
    overridden: await createEvent(db, "Vizinhos do prédio", "closed", OVERRIDDEN_CREW, 6, { variation: 1, price: 0 }),
  };
}
