import "server-only";
import { and, eq } from "drizzle-orm";
import { schema } from "@/db";
import { withLockedEvent } from "@/domain/events/lock";
import { cleanText, failure, type Result } from "@/domain/events/rules";
import { deleteStatusesOf } from "@/domain/message-cleanup";
import { nameForResult } from "./display-name";
import { MAX_PERSON_NAME_LENGTH } from "./paste";

const { outboxMessages, people } = schema;

const PERSON_GONE = "Essa pessoa não está mais no evento.";

/**
 * A correction beats the person's own answer. Left blank, it clears and their own name shows again,
 * unless they were force-included without one: whoever draws them receives the name (see overrides.ts).
 */
export async function correctPersonName(eventId: string, personId: string, name: string): Promise<Result> {
  const clean = cleanText(name);
  if (clean.length > MAX_PERSON_NAME_LENGTH) return failure(`O nome pode ter até ${MAX_PERSON_NAME_LENGTH} caracteres.`);

  return withLockedEvent(eventId, async (tx) => {
    const [person] = await tx
      .select({ override: people.override, fullName: people.fullName })
      .from(people)
      .where(and(eq(people.id, personId), eq(people.eventId, eventId)));
    if (!person) return failure(PERSON_GONE);

    const wouldBeNameless = !clean && nameForResult({ ...person, nameOverride: null }) === null;
    if (wouldBeNameless && person.override === "include") {
      return failure("Quem foi incluído à mão precisa de um nome, porque quem tirar essa pessoa vai recebê-lo.");
    }

    await tx.update(people).set({ nameOverride: clean || null }).where(eq(people.id, personId));
    return { ok: true };
  });
}

/**
 * For wrong numbers: someone who hasn't answered. The row lock settles this against their Answer
 * committing. After the draw, taking someone out has to repair the chain, which is #6's command.
 */
export function removePerson(eventId: string, personId: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "drawn") return failure("Depois do sorteio, a remoção é feita pelo reparo do sorteio.");

    const [person] = await tx
      .select({ answerStatus: people.answerStatus })
      .from(people)
      .where(and(eq(people.id, personId), eq(people.eventId, eventId)));
    if (!person) return failure(PERSON_GONE);
    if (person.answerStatus !== "none") return failure("Essa pessoa já respondeu e não pode ser removida.");

    await deleteStatusesOf(tx, eq(outboxMessages.personId, personId));
    await tx.delete(people).where(eq(people.id, personId));
    return { ok: true };
  });
}
