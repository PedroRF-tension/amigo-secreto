import "server-only";
import { schema } from "@/db";
import { withLockedEvent } from "@/domain/events/lock";
import { failure, type Result } from "@/domain/events/rules";
import { queueMessage } from "@/domain/outbox";
import { generateToken } from "@/lib/crypto";
import { parsePaste, type ReportedLine } from "./paste";

const { people } = schema;

const ALREADY_IN_EVENT = "Já está no evento";

export interface AddedPeople {
  added: number;
  /** How many invites went in the outbox: everyone added, while the Event is collecting. */
  invited: number;
  invalid: ReportedLine[];
  duplicates: ReportedLine[];
}

/**
 * Adds what the admin pasted. Good lines go in and the rest come back reported, never dropped. The row
 * lock settles this against #3's send: whichever comes second sees the other, so nobody is missed.
 */
export function addPeople(
  eventId: string,
  { text, consent }: { text: string; consent: boolean },
  now = new Date(),
): Promise<Result<AddedPeople>> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (!consent) return failure("Confirme que essas pessoas concordaram em participar.");
    if (event.stage === "closed") return failure("O formulário está fechado. Reabra o evento para adicionar pessoas.");
    if (event.stage === "drawn") return failure("Depois do sorteio, não dá para adicionar pessoas.");

    const parsed = parsePaste(text);
    if (parsed.people.length + parsed.invalid.length + parsed.duplicates.length === 0) {
      return failure("Cole pelo menos um número.");
    }

    const inserted = parsed.people.length
      ? await tx
          .insert(people)
          .values(
            parsed.people.map((person, index) => ({
              eventId,
              phone: person.phone,
              phoneKey: person.phoneKey,
              flowToken: generateToken(),
              panelName: person.name,
              consentAt: now,
              // One statement gives every row the same now(): this keeps the list in the order pasted.
              createdAt: new Date(now.getTime() + index),
            })),
          )
          .onConflictDoNothing({ target: [people.eventId, people.phoneKey] })
          .returning({ id: people.id, phoneKey: people.phoneKey })
      : [];

    if (event.stage === "collecting") {
      for (const person of inserted) await queueMessage(tx, { eventId, personId: person.id, kind: "invite" });
    }

    const insertedKeys = new Set(inserted.map((person) => person.phoneKey));
    const alreadyInEvent = parsed.people
      .filter((person) => !insertedKeys.has(person.phoneKey))
      .map((person) => ({ line: person.line, reason: ALREADY_IN_EVENT }));

    return {
      ok: true,
      added: inserted.length,
      invited: event.stage === "collecting" ? inserted.length : 0,
      invalid: parsed.invalid,
      duplicates: mergeInPasteOrder(text, [...alreadyInEvent, ...parsed.duplicates]),
    };
  });
}

/** Lists repeats in the order they were pasted, wherever they were found. */
function mergeInPasteOrder(text: string, reported: ReportedLine[]): ReportedLine[] {
  return reported
    .map((item) => ({ item, position: text.indexOf(item.line) }))
    .sort((a, b) => a.position - b.position)
    .map(({ item }) => item);
}
