import { and, count, eq, inArray, isNull, ne, notExists, or } from "drizzle-orm";
import { schema, type Tx } from "@/db";
import { lockEvent, safeTransaction } from "@/domain/events/lock";
import { deadlineError } from "@/domain/events/rules";
import { queueMessage } from "@/domain/outbox";
import { whatsappConfig } from "@/whatsapp/config";

const { events, outboxMessages, people } = schema;

export const MIN_PEOPLE_TO_SEND = 2;

export type InviteRefusal =
  | "not_found"
  | "wrong_stage"
  | "too_few_people"
  | "deadline_passed"
  | "whatsapp_not_configured";
export type InviteResult = { ok: true; outboxIds: string[] } | { ok: false; reason: InviteRefusal };

function queueInvites(tx: Tx, eventId: string, personIds: string[]): Promise<string[]> {
  return Promise.all(personIds.map((personId) => queueMessage(tx, { eventId, personId, kind: "invite" })));
}

const notExcluded = or(isNull(people.override), ne(people.override, "exclude"));

/**
 * "Enviar formulário": opens the form and queues everyone's invite, or does neither. A deadline left as it was
 * can have passed by now, and the next sweep would close the form right after inviting everyone.
 */
export async function sendForm(eventId: string, now = new Date()): Promise<InviteResult> {
  if (!whatsappConfig()) return { ok: false, reason: "whatsapp_not_configured" };

  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, reason: "not_found" };
    if (event.stage !== "draft") return { ok: false, reason: "wrong_stage" };
    if (deadlineError(event.deadlineAt, now)) return { ok: false, reason: "deadline_passed" };

    const [{ total }] = await tx.select({ total: count() }).from(people).where(eq(people.eventId, eventId));
    if (total < MIN_PEOPLE_TO_SEND) return { ok: false, reason: "too_few_people" };

    return { ok: true, outboxIds: await openForm(tx, eventId, now) };
  });
}

/**
 * Moves a locked draft to collecting and queues everyone's invite. "Enviar formulário" calls it, and so does
 * the first person to join by link, who shouldn't have to wait for the admin.
 */
export async function openForm(tx: Tx, eventId: string, now: Date): Promise<string[]> {
  await tx.update(events).set({ stage: "collecting", invitesSentAt: now, updatedAt: now }).where(eq(events.id, eventId));
  const invited = await tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.eventId, eventId), notExcluded));
  return queueInvites(tx, eventId, invited.map((person) => person.id));
}

/** Reminders are invites too. Skips anyone who answered, was excluded, or still has one in the queue. */
async function reinvite(eventId: string, onlyPersonIds?: string[]): Promise<InviteResult> {
  if (!whatsappConfig()) return { ok: false, reason: "whatsapp_not_configured" };

  return safeTransaction(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (!event) return { ok: false, reason: "not_found" };
    if (event.stage !== "collecting") return { ok: false, reason: "wrong_stage" };

    const stillQueued = tx
      .select({ id: outboxMessages.id })
      .from(outboxMessages)
      .where(
        and(
          eq(outboxMessages.personId, people.id),
          eq(outboxMessages.kind, "invite"),
          eq(outboxMessages.state, "queued"),
        ),
      );
    const pending = await tx
      .select({ id: people.id })
      .from(people)
      .where(
        and(
          eq(people.eventId, eventId),
          eq(people.answerStatus, "none"),
          notExcluded,
          notExists(stillQueued),
          onlyPersonIds ? inArray(people.id, onlyPersonIds) : undefined,
        ),
      );
    return { ok: true, outboxIds: await queueInvites(tx, eventId, pending.map((person) => person.id)) };
  });
}

/** "Lembrar pendentes". */
export function remindPending(eventId: string): Promise<InviteResult> {
  return reinvite(eventId);
}

/** A resend for chosen people, under the same rules as a reminder. */
export function resendInvites(eventId: string, personIds: string[]): Promise<InviteResult> {
  return reinvite(eventId, personIds);
}
