import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema, type DbOrTx, type Tx } from "@/db";
import { NOT_NEEDED } from "@/domain/delivery/derive";
import { withLockedEvent } from "@/domain/events/lock";
import { cleanText, failure, type Result } from "@/domain/events/rules";
import { queueMessage } from "@/domain/outbox";
import { nameForResult } from "@/domain/people/display-name";
import { MAX_PERSON_NAME_LENGTH, parsePaste } from "@/domain/people/paste";
import { generateToken } from "@/lib/crypto";
import { MIN_PEOPLE_IN_CHAIN, reshape, type ReshapeRefusal, type Rng } from "./chain";
import { secureRng } from "./run";

const { drawAssignments, outboxMessages, people, events } = schema;

const REFUSAL: Record<ReshapeRefusal, string> = {
  nothing_to_do: "Marque quem não veio ou adicione quem entra.",
  too_few_people: `O sorteio precisa continuar com pelo menos ${MIN_PEOPLE_IN_CHAIN} pessoas.`,
  not_in_chain: "Alguém marcado como ausente não está no sorteio.",
  already_in_chain: "Alguém que entraria já está no sorteio.",
  needs_volunteer: "Entra mais gente do que saiu. Escolha quem tira quem entra a mais.",
  volunteer_not_in_chain: "Quem vai tirar quem entra a mais precisa estar no sorteio.",
};

export interface DrawAdjustment {
  /** People in the chain who didn't come. */
  absentIds: string[];
  /** People already in the Event who come in now: left out, never answered, or taken out before. */
  joiningIds: string[];
  /**
   * Present people who agreed to take the latecomers beyond the number absent. The only ones present whose
   * target changes for a latecomer.
   */
  volunteerIds?: string[];
  /** Names typed for joining people who have none a Result can carry. */
  names?: Record<string, string>;
  /** New people, one "name number" per line, as in the paste box. */
  newPeople?: string;
  consent?: boolean;
}

type Joining = { id: string; typedName: string | null };

/** Reads the new people and the names typed, refusing anything their giver couldn't receive. */
async function collectJoining(
  tx: Tx,
  eventId: string,
  adjustment: DrawAdjustment,
  now: Date,
): Promise<Result<{ joining: Joining[] }>> {
  const typed = (id: string) => cleanText(adjustment.names?.[id] ?? "") || null;
  const joining = new Map<string, Joining>(adjustment.joiningIds.map((id) => [id, { id, typedName: typed(id) }]));

  const pasted = (adjustment.newPeople ?? "").trim();
  if (pasted) {
    if (!adjustment.consent) return failure("Confirme que as pessoas novas concordaram em participar.");
    const parsed = parsePaste(pasted);
    const [problem] = [...parsed.invalid, ...parsed.duplicates];
    if (problem) return failure(`${problem.reason}: ${problem.line}`);
    const nameless = parsed.people.find((person) => !person.name);
    if (nameless) return failure(`Escreva o nome de quem entra: ${nameless.line}`);

    const known = parsed.people.length
      ? await tx
          .select({ id: people.id, phoneKey: people.phoneKey })
          .from(people)
          .where(and(eq(people.eventId, eventId), inArray(people.phoneKey, parsed.people.map((p) => p.phoneKey))))
      : [];
    for (const [index, person] of parsed.people.entries()) {
      const name = cleanText(person.name ?? "").slice(0, MAX_PERSON_NAME_LENGTH);
      const existing = known.find((row) => row.phoneKey === person.phoneKey);
      if (existing) {
        joining.set(existing.id, { id: existing.id, typedName: joining.get(existing.id)?.typedName ?? name });
        continue;
      }
      const [inserted] = await tx
        .insert(people)
        .values({
          eventId,
          phone: person.phone,
          phoneKey: person.phoneKey,
          flowToken: generateToken(),
          panelName: name,
          // The admin typed it knowing whoever draws this person receives it.
          nameOverride: name,
          consentAt: now,
          createdAt: new Date(now.getTime() + index),
        })
        .returning({ id: people.id });
      joining.set(inserted.id, { id: inserted.id, typedName: null });
    }
  }

  const ids = [...joining.keys()];
  const rows = ids.length
    ? await tx
        .select({ id: people.id, nameOverride: people.nameOverride, fullName: people.fullName })
        .from(people)
        .where(and(eq(people.eventId, eventId), inArray(people.id, ids)))
    : [];
  if (rows.length !== ids.length) return failure("Alguém que entraria não está mais no evento.");
  for (const row of rows) {
    const entry = joining.get(row.id) as Joining;
    if (nameForResult(row) !== null) entry.typedName = null;
    else if (!entry.typedName) return failure("Escreva o nome de quem entra sem nome: quem tirar essa pessoa vai recebê-lo.");
  }
  return { ok: true, joining: [...joining.values()] };
}

/**
 * Takes absent people out of a drawn chain and brings latecomers in, in one step (see `reshape`). Only the
 * givers whose target changed get an Update, read at send time, and latecomers get a Result. Update rows
 * are padded to a count that depends only on what the admin chose (docs/adr/0006). It answers with
 * nothing but success or a refusal: who changed stops here (docs/adr/0004).
 */
export function adjustDraw(
  eventId: string,
  adjustment: DrawAdjustment,
  { now = new Date(), rng = secureRng }: { now?: Date; rng?: Rng } = {},
): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "drawn") return failure("Só dá para ajustar um sorteio que já aconteceu.");

    const absentIds = [...new Set(adjustment.absentIds)];
    const collected = await collectJoining(tx, eventId, adjustment, now);
    if (!collected.ok) return collected;
    const { joining } = collected;

    const inThisEvent = eq(drawAssignments.eventId, eventId);
    const chain = await tx
      .select({ giverId: drawAssignments.giverId, receiverId: drawAssignments.receiverId })
      .from(drawAssignments)
      .where(inThisEvent);
    const reshaped = reshape(
      chain,
      { absent: absentIds, joining: joining.map((person) => person.id), volunteers: adjustment.volunteerIds ?? [] },
      rng,
    );
    if (!reshaped.ok) return failure(REFUSAL[reshaped.reason]);

    await tx.delete(drawAssignments).where(inThisEvent);
    await tx.insert(drawAssignments).values(reshaped.chain.map((pair) => ({ eventId, ...pair })));

    if (absentIds.length) {
      await tx.update(people).set({ removedFromDrawAt: now }).where(inArray(people.id, absentIds));
    }
    for (const person of joining) {
      await tx
        .update(people)
        .set({ removedFromDrawAt: null, override: "include", ...(person.typedName ? { nameOverride: person.typedName } : {}) })
        .where(eq(people.id, person.id));
    }

    // In the people's own order, never the chain's: sends follow the queue (docs/adr/0004).
    const joiningInOrder = joining.length
      ? await tx
          .select({ id: people.id })
          .from(people)
          .where(inArray(people.id, joining.map((person) => person.id)))
          .orderBy(asc(people.createdAt), asc(people.id))
      : [];
    for (const { id } of joiningInOrder) await queueMessage(tx, { eventId, personId: id, kind: "result" });

    const changed = [...reshaped.changedGivers].sort();
    for (const personId of changed) await queueMessage(tx, { eventId, personId, kind: "update" });
    const padding = reshaped.updateCount - changed.length;
    if (padding > 0) {
      // Recorded and never sent, so the count can't tell how many givers really changed.
      await tx.insert(outboxMessages).values(
        Array.from({ length: padding }, () => ({
          eventId,
          personId: changed[0],
          kind: "update" as const,
          state: "failed" as const,
          errorDetail: NOT_NEEDED,
        })),
      );
    }

    if (event.starterPersonId && absentIds.includes(event.starterPersonId)) {
      await tx.update(events).set({ starterPersonId: null, starterAnnouncedAt: null, updatedAt: now }).where(eq(events.id, eventId));
    } else if (event.starterPersonId && event.starterAnnouncedAt) {
      for (const { id } of joiningInOrder) await queueMessage(tx, { eventId, personId: id, kind: "starter" });
    }
    return { ok: true };
  });
}

/** Takes one person out after the draw: their giver takes over their target and gets an Update. */
export function repairChain(eventId: string, personId: string, now = new Date()): Promise<Result> {
  return adjustDraw(eventId, { absentIds: [personId], joiningIds: [] }, { now });
}

export type RepairOption = "available" | "too_few_people" | "not_in_chain";

/** What the person's page can offer. Reads one side of the table, so it can't tell who drew whom. */
export async function repairOption(eventId: string, personId: string): Promise<RepairOption> {
  const givers = await chainMemberIds(eventId);
  if (!givers.includes(personId)) return "not_in_chain";
  return givers.length > MIN_PEOPLE_IN_CHAIN ? "available" : "too_few_people";
}

/** Who is in the chain right now. Only the givers' side, so it says nothing about who drew whom. */
export async function chainMemberIds(eventId: string): Promise<string[]> {
  const givers = await db()
    .select({ id: drawAssignments.giverId })
    .from(drawAssignments)
    .where(eq(drawAssignments.eventId, eventId));
  return givers.map((giver) => giver.id);
}

/**
 * Who is in the chain now, in the people's order. Only the givers' side, so it says nothing about who drew
 * whom: the starter is drawn from this.
 */
export async function chainMembersInOrder(conn: DbOrTx, eventId: string): Promise<string[]> {
  const rows = await conn
    .select({ id: people.id })
    .from(drawAssignments)
    .innerJoin(people, eq(people.id, drawAssignments.giverId))
    .where(and(eq(drawAssignments.eventId, eventId), isNull(people.removedFromDrawAt)))
    .orderBy(asc(people.createdAt), asc(people.id));
  return rows.map((row) => row.id);
}

/** Everyone in the Event, for the adjust page, marked by whether they're in the chain right now. */
export async function adjustablePeople(eventId: string) {
  const [members, everyone] = await Promise.all([
    chainMemberIds(eventId),
    db()
      .select({
        id: people.id,
        phone: people.phone,
        nameOverride: people.nameOverride,
        fullName: people.fullName,
        panelName: people.panelName,
      })
      .from(people)
      .where(eq(people.eventId, eventId))
      .orderBy(asc(people.createdAt), asc(people.id)),
  ]);
  const inChain = new Set(members);
  return everyone.map((person) => ({ ...person, inChain: inChain.has(person.id) }));
}
