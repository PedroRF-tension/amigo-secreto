import "server-only";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/db";
import { deriveDelivery, deliveryStatus, OUT_OF_THE_DRAW, type PersonStatus } from "@/domain/delivery/derive";
import { loadStatuses } from "@/domain/delivery/queries";
import { withLockedEvent } from "@/domain/events/lock";
import { failure, type Result } from "@/domain/events/rules";
import { queueMessage } from "@/domain/outbox";
import { displayName } from "@/domain/people/display-name";

const { outboxMessages, people } = schema;

export interface ResultRow {
  id: string;
  name: string;
  kind: "result" | "left_out";
  status: PersonStatus;
  canResend: boolean;
}

/**
 * The Results area, one row per person who got a Result or a Left-out notice. It never reads an Update:
 * a status on someone's row would reveal who drew the person removed (docs/adr/0004).
 */
export async function listResults(eventId: string): Promise<ResultRow[]> {
  const messages = await db()
    .select({
      personId: people.id,
      phone: people.phone,
      nameOverride: people.nameOverride,
      fullName: people.fullName,
      panelName: people.panelName,
      removedFromDrawAt: people.removedFromDrawAt,
      kind: outboxMessages.kind,
      state: outboxMessages.state,
      wamid: outboxMessages.wamid,
      errorCode: outboxMessages.errorCode,
      errorDetail: outboxMessages.errorDetail,
    })
    .from(outboxMessages)
    .innerJoin(people, eq(people.id, outboxMessages.personId))
    .where(and(eq(outboxMessages.eventId, eventId), inArray(outboxMessages.kind, ["result", "left_out"])))
    .orderBy(asc(people.createdAt), desc(outboxMessages.createdAt));

  const latest = new Map<string, (typeof messages)[number]>();
  for (const message of messages) if (!latest.has(message.personId)) latest.set(message.personId, message);

  const statuses = await loadStatuses(db(), [...latest.values()]);
  return [...latest.values()].map((message) => {
    const delivery = deriveDelivery(message, (message.wamid && statuses.get(message.wamid)) || []);
    const removed = message.removedFromDrawAt !== null;
    return {
      id: message.personId,
      name: displayName(message),
      kind: message.kind as ResultRow["kind"],
      status: removed ? OUT_OF_THE_DRAW : deliveryStatus(delivery),
      canResend: !removed && delivery.state !== "queued",
    };
  });
}

/** A Result or notice again, as a new message whose content is read when it goes out. */
export function resendResult(eventId: string, personId: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "drawn") return failure("O sorteio ainda não aconteceu.");

    const [latest] = await tx
      .select({ kind: outboxMessages.kind, state: outboxMessages.state, removedFromDrawAt: people.removedFromDrawAt })
      .from(outboxMessages)
      .innerJoin(people, eq(people.id, outboxMessages.personId))
      .where(
        and(
          eq(outboxMessages.eventId, eventId),
          eq(outboxMessages.personId, personId),
          inArray(outboxMessages.kind, ["result", "left_out"]),
        ),
      )
      .orderBy(desc(outboxMessages.createdAt))
      .limit(1);
    if (!latest) return failure("Essa pessoa não recebe mensagem neste sorteio.");
    if (latest.removedFromDrawAt) return failure("Essa pessoa saiu do sorteio.");
    if (latest.state === "queued") return failure("A mensagem dessa pessoa já está na fila.");

    await queueMessage(tx, { eventId, personId, kind: latest.kind });
    return { ok: true };
  });
}

const updateFacts = {
  id: outboxMessages.id,
  state: outboxMessages.state,
  wamid: outboxMessages.wamid,
  errorCode: outboxMessages.errorCode,
  errorDetail: outboxMessages.errorDetail,
};

/** The kinds the panel only ever counts: Updates, and who-starts announcements. */
export type CountedKind = "update" | "starter";

const messagesOf = (eventId: string, kind: CountedKind) =>
  and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.kind, kind));

export interface UpdateCounts {
  total: number;
  failed: number;
}

/**
 * All the panel ever learns about Updates. It doesn't select whose they are, so there's nothing here to
 * leak: a per-person status would reveal who drew the person removed (docs/adr/0004).
 */
export async function countUpdates(eventId: string, kind: CountedKind = "update"): Promise<UpdateCounts> {
  const updates = await db().select(updateFacts).from(outboxMessages).where(messagesOf(eventId, kind));
  const statuses = await loadStatuses(db(), updates);

  const deliveries = updates.map((update) =>
    deriveDelivery(update, (update.wamid && statuses.get(update.wamid)) || []),
  );
  return {
    // Every Update counts, even one dropped because its giver left too, or recorded only to pad the count
    // (docs/adr/0006). Leaving those out would make the total depend on who drew whom.
    total: deliveries.length,
    failed: deliveries.filter((delivery) => delivery.state === "failed" && !delivery.cancelled).length,
  };
}

/**
 * "Reenviar falhas". Puts failed Updates back in the queue as they are, so the count stays one per Update
 * and the admin never has to choose whose. A failure can sit on the row or only in a later webhook, so
 * this asks the same derivation the count does.
 */
export function resendFailedUpdates(eventId: string, kind: CountedKind = "update"): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "drawn") return failure("O sorteio ainda não aconteceu.");

    const updates = await tx.select(updateFacts).from(outboxMessages).where(messagesOf(eventId, kind));
    const statuses = await loadStatuses(tx, updates);
    const failed = updates.filter((update) => {
      const delivery = deriveDelivery(update, (update.wamid && statuses.get(update.wamid)) || []);
      return delivery.state === "failed" && !delivery.cancelled;
    });

    for (const update of failed) {
      // Only if it's still that same failed attempt: the webhook may have queued it and the worker sent it.
      await tx
        .update(outboxMessages)
        .set({ state: "queued", wamid: null, attempts: 0, errorCode: null, errorDetail: null })
        .where(
          and(
            eq(outboxMessages.id, update.id),
            eq(outboxMessages.state, update.state),
            update.wamid ? eq(outboxMessages.wamid, update.wamid) : isNull(outboxMessages.wamid),
          ),
        );
    }
    return { ok: true };
  });
}
