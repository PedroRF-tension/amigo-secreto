import "server-only";
import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "@/db";
import { lockEvent, safeTransaction, withLockedEvent } from "@/domain/events/lock";
import { deadlineError, failure, type Result } from "@/domain/events/rules";
import { openForm } from "@/domain/invites";
import { generateToken } from "@/lib/crypto";
import { generateJoinCode } from "./join-code";
import { MAX_PERSON_NAME_LENGTH } from "./paste";
import { normalizePhone } from "./phone";

const { events, inboundMessages, outboxMessages, people } = schema;

/** What happened to a message carrying a Join link's code, which decides the reply. */
export type JoinOutcome =
  /** No reply: Meta redelivered a message we already handled, or the sender's ID isn't a phone number. */
  | { kind: "ignored" }
  /** A code that matches no Event's link: turned off, regenerated, or mistyped. */
  | { kind: "inactive" }
  /**
   * In the Event, and their invite is queued to go out inside the window their message opened. If this join
   * opened the form, everyone else's invite is queued too: all of them are in `outboxIds`, theirs first.
   */
  | { kind: "invited"; outboxIds: string[]; event: JoinEvent }
  | { kind: "answered" | "excluded" | "closed" | "drawn"; event: JoinEvent };

export interface JoinEvent {
  name: string;
  organizerName: string;
}

export interface JoinMessage {
  /** The inbound message's ID, which dedupes Meta's redeliveries. */
  wamid: string;
  code: string;
  /** The sender's WhatsApp ID. For Brazil it drops the 9th digit, which `phone_key` absorbs (docs/adr/0005). */
  waId: string;
  profileName: string | null;
  receivedAt: Date;
}

/**
 * Adds whoever sent a Join link's message, or finds them if they're already in. They wrote to us themselves,
 * so the message is their consent and proves the number is theirs. Takes the Event's lock like `addPeople`
 * and `sendForm`, so a join racing "Enviar formulário" is either invited by it or opens the form itself.
 */
export async function joinByMessage(message: JoinMessage): Promise<JoinOutcome> {
  const phone = normalizePhone(`+${message.waId}`);
  if (!phone) return { kind: "ignored" };

  return safeTransaction(async (tx): Promise<JoinOutcome> => {
    // In the same transaction as the join, so a join that fails leaves the message for Meta's retry.
    const [fresh] = await tx
      .insert(inboundMessages)
      .values({ wamid: message.wamid, receivedAt: message.receivedAt })
      .onConflictDoNothing()
      .returning({ wamid: inboundMessages.wamid });
    if (!fresh) return { kind: "ignored" };

    const [found] = await tx.select({ id: events.id }).from(events).where(eq(events.joinCode, message.code)).limit(1);
    if (!found) return { kind: "inactive" };
    const event = await lockEvent(tx, found.id);
    // The link may have been turned off or regenerated while this waited for the lock.
    if (!event || event.joinCode !== message.code) return { kind: "inactive" };
    const about: JoinEvent = { name: event.name, organizerName: event.organizerName };
    if (event.stage === "closed") return { kind: "closed", event: about };
    if (event.stage === "drawn") return { kind: "drawn", event: about };

    await tx
      .insert(people)
      .values({
        eventId: event.id,
        phone: phone.phone,
        phoneKey: phone.phoneKey,
        flowToken: generateToken(),
        // The panel's label until they answer with their own name. Never reaches a Result (display-name.ts).
        panelName: message.profileName?.trim().slice(0, MAX_PERSON_NAME_LENGTH) || null,
        consentAt: message.receivedAt,
      })
      .onConflictDoNothing({ target: [people.eventId, people.phoneKey] });
    const [person] = await tx
      .select({ id: people.id, answerStatus: people.answerStatus, override: people.override })
      .from(people)
      .where(and(eq(people.eventId, event.id), eq(people.phoneKey, phone.phoneKey)));

    if (person.override === "exclude") return { kind: "excluded", event: about };
    if (person.answerStatus !== "none") return { kind: "answered", event: about };

    // Nobody waits for the admin: the first join opens the form, as "Enviar formulário" would, unless its
    // deadline has already passed, which would close it again at the next sweep.
    let others: string[] = [];
    if (event.stage === "draft") {
      if (deadlineError(event.deadlineAt, message.receivedAt)) return { kind: "closed", event: about };
      others = await openForm(tx, event.id, message.receivedAt);
    }

    // An invite still waiting in the queue just goes inside the window now, rather than a second one.
    const [queued] = await tx
      .update(outboxMessages)
      .set({ windowOpenedAt: message.receivedAt })
      .where(
        and(
          eq(outboxMessages.personId, person.id),
          eq(outboxMessages.kind, "invite"),
          eq(outboxMessages.state, "queued"),
        ),
      )
      .returning({ id: outboxMessages.id });
    const theirs =
      queued ??
      (
        await tx
          .insert(outboxMessages)
          .values({ eventId: event.id, personId: person.id, kind: "invite", windowOpenedAt: message.receivedAt })
          .returning({ id: outboxMessages.id })
      )[0];
    return { kind: "invited", outboxIds: [theirs.id, ...others.filter((id) => id !== theirs.id)], event: about };
  });
}

/** Turns the Join link on with a new code, which also retires any old link. */
export function enableJoinLink(eventId: string): Promise<Result<{ code: string }>> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "closed" || event.stage === "drawn") {
      return failure("O link de entrada só funciona antes de encerrar as respostas.");
    }
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = generateJoinCode();
      const [taken] = await tx.select({ id: events.id }).from(events).where(eq(events.joinCode, code)).limit(1);
      if (taken) continue;
      await tx.update(events).set({ joinCode: code, updatedAt: new Date() }).where(eq(events.id, eventId));
      return { ok: true, code };
    }
    return failure("Não deu para gerar o link. Tente de novo.");
  });
}

export function disableJoinLink(eventId: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx) => {
    await tx.update(events).set({ joinCode: null, updatedAt: new Date() }).where(eq(events.id, eventId));
    return { ok: true };
  });
}

/** Removes dedupe rows older than Meta's longest redelivery window, with room to spare. */
export async function pruneInboundMessages(now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - 8 * 24 * 60 * 60_000);
  await db().delete(inboundMessages).where(lt(inboundMessages.receivedAt, cutoff));
}

