import { aliasedTable, and, desc, eq, exists, gt, isNotNull, not, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { NOT_NEEDED } from "@/domain/delivery/derive";
import { whatsappConfig, type WhatsappConfig } from "./config";
import { classifyFailure } from "./errors";
import { sendFlowMessage, sendTemplateMessage } from "./graph-client";
import { isFlowMessage, MESSAGE_BUILDERS } from "./messages";
import { getMessagingPause, pauseMessaging } from "./pause";

const { events, messageStatuses, outboxMessages, people } = schema;

/** WhatsApp allows about 1 message per 6 s to the same person. */
const PAIR_SPACING_MS = 6_000;
const MAX_ATTEMPTS = 8;
const MAX_BACKOFF_MS = 5 * 60_000;
const DETAIL_MAX_LENGTH = 500;

export type SendOutcome =
  | { kind: "sent"; wamid: string }
  | { kind: "retry"; delayMs: number }
  /** This person's row shows the failure, or the message was dropped. */
  | { kind: "failed" }
  /** The queue is paused, and the row waits for the admin to resume. */
  | { kind: "paused" }
  /** Nothing to do: already sent, being sent, deleted or not configured. */
  | { kind: "skipped" };

const pairRetryDelay = (attempts: number) => PAIR_SPACING_MS * Math.max(attempts, 1);
const backoffDelay = (attempts: number) => Math.min(5_000 * 2 ** Math.max(attempts - 1, 0), MAX_BACKOFF_MS);

/**
 * Sends one outbox row. The row lock is held across the HTTP call, so two workers can't both send it,
 * and nothing else ever waits on it: the webhook only touches rows already marked sent. That's what
 * makes a status arriving before the send response harmless.
 */
export async function sendOutboxMessage(outboxId: string, now = new Date()): Promise<SendOutcome> {
  const config = whatsappConfig();
  if (!config) return { kind: "skipped" };

  const outcome = await db().transaction((tx) => attemptSend(tx, config, outboxId, now));
  if (outcome.kind !== "sent") return outcome;

  // A failure may have outrun the response, and its webhook couldn't find this row's wamid yet.
  const settled = await settleFailedStatus(outcome.wamid);
  if (!settled) return outcome;
  return settled.delayMs === null ? { kind: "paused" } : { kind: "retry", delayMs: settled.delayMs };
}

async function attemptSend(tx: Tx, config: WhatsappConfig, outboxId: string, now: Date): Promise<SendOutcome> {
  const [row] = await tx
    .select({ outbox: outboxMessages, event: events, person: people })
    .from(outboxMessages)
    .innerJoin(events, eq(events.id, outboxMessages.eventId))
    .innerJoin(people, eq(people.id, outboxMessages.personId))
    .where(and(eq(outboxMessages.id, outboxId), eq(outboxMessages.state, "queued")))
    .for("update", { of: outboxMessages, skipLocked: true })
    .limit(1);
  if (!row) return { kind: "skipped" };
  if (await getMessagingPause(tx)) return { kind: "paused" };

  const { event, outbox, person } = row;
  const markFailed = (values: { errorCode?: number | null; errorDetail: string | null; attempts?: number }) =>
    tx.update(outboxMessages).set({ state: "failed", ...values }).where(eq(outboxMessages.id, outboxId));

  const adopted = await sentWithoutResponse(tx, outboxId);
  if (adopted) {
    await tx.update(outboxMessages).set({ state: "sent", wamid: adopted, sentAt: now }).where(eq(outboxMessages.id, outboxId));
    return { kind: "sent", wamid: adopted };
  }

  const build = MESSAGE_BUILDERS[outbox.kind];
  if (!build) return { kind: "skipped" };
  const message = await build({ tx, event, person, outbox, now });
  if (!message) {
    await markFailed({ errorDetail: NOT_NEEDED });
    return { kind: "failed" };
  }

  const waitMs = await waitForPairSpacing(tx, person.phone, now);
  if (waitMs > 0) return { kind: "retry", delayMs: waitMs };

  const result = isFlowMessage(message)
    ? await sendFlowMessage(config, { to: person.phone, flow: message, callbackData: outboxId })
    : await sendTemplateMessage(config, { to: person.phone, template: message, callbackData: outboxId });
  const attempts = outbox.attempts + 1;

  if (result.ok) {
    await tx
      .update(outboxMessages)
      .set({ state: "sent", wamid: result.wamid, sentAt: now, attempts, errorCode: null, errorDetail: null })
      .where(eq(outboxMessages.id, outboxId));
    return { kind: "sent", wamid: result.wamid };
  }

  const failure = classifyFailure(result);
  const errorCode = result.code ?? result.httpStatus;
  const errorDetail = result.title?.slice(0, DETAIL_MAX_LENGTH) ?? null;

  if (failure.kind === "global") {
    await pauseMessaging(tx, errorCode ?? 0, failure.category);
    return { kind: "paused" };
  }
  if ((failure.kind === "pair_rate" || failure.kind === "transient") && attempts < MAX_ATTEMPTS) {
    await tx.update(outboxMessages).set({ attempts, errorCode, errorDetail }).where(eq(outboxMessages.id, outboxId));
    return { kind: "retry", delayMs: failure.kind === "pair_rate" ? pairRetryDelay(attempts) : backoffDelay(attempts) };
  }
  await markFailed({ attempts, errorCode, errorDetail });
  console.warn(`[outbox] ${outboxId} failed with ${errorCode ?? "no code"}`);
  return { kind: "failed" };
}

/**
 * A status for this row whose wamid hasn't failed means an earlier attempt did go out and only its
 * response was lost, so sending again would be a duplicate.
 */
async function sentWithoutResponse(tx: Tx, outboxId: string): Promise<string | null> {
  const failed = aliasedTable(messageStatuses, "failed");
  const [status] = await tx
    .select({ wamid: messageStatuses.wamid })
    .from(messageStatuses)
    .where(
      and(
        eq(messageStatuses.outboxId, outboxId),
        not(
          exists(
            tx
              .select({ id: failed.id })
              .from(failed)
              .where(and(eq(failed.wamid, messageStatuses.wamid), eq(failed.status, "failed"))),
          ),
        ),
      ),
    )
    .limit(1);
  return status?.wamid ?? null;
}

/** Milliseconds until this phone can get another message. The lock covers sends racing each other. */
async function waitForPairSpacing(tx: Tx, phone: string, now: Date): Promise<number> {
  const [lock] = await tx.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${phone}, 0)) as acquired`,
  );
  if (!lock.acquired) return PAIR_SPACING_MS;

  const [last] = await tx
    .select({ sentAt: outboxMessages.sentAt })
    .from(outboxMessages)
    .innerJoin(people, eq(people.id, outboxMessages.personId))
    .where(and(eq(people.phone, phone), isNotNull(outboxMessages.sentAt)))
    .orderBy(desc(outboxMessages.sentAt))
    .limit(1);
  return last?.sentAt ? Math.max(last.sentAt.getTime() + PAIR_SPACING_MS - now.getTime(), 0) : 0;
}

export interface Requeued {
  outboxId: string;
  /** Null when the queue is paused, so nothing should be scheduled. */
  delayMs: number | null;
}

/**
 * Acts on a failed status for a message that went out. A failure only a retry can fix puts the row back
 * in the queue, and a global one also pauses. Taking the row off that wamid is what makes this
 * idempotent: Meta replaying the webhook finds nothing to do, and so can't pause again after a resume.
 */
export async function settleFailedStatus(wamid: string): Promise<Requeued | null> {
  return db().transaction(async (tx) => {
    const statuses = await tx
      .select({ status: messageStatuses.status, errorCode: messageStatuses.errorCode })
      .from(messageStatuses)
      .where(eq(messageStatuses.wamid, wamid));
    const failed = statuses.find((status) => status.status === "failed");
    if (failed?.errorCode == null) return null;
    if (statuses.some((status) => status.status === "delivered" || status.status === "read")) return null;

    const failure = classifyFailure({ code: failed.errorCode });
    if (failure.kind === "undeliverable" || failure.kind === "permanent") return null;

    const stillOurs = and(eq(outboxMessages.wamid, wamid), eq(outboxMessages.state, "sent"));
    const [row] = await tx
      .update(outboxMessages)
      .set({ state: "queued", wamid: null })
      .where(failure.kind === "global" ? stillOurs : and(stillOurs, sql`${outboxMessages.attempts} < ${MAX_ATTEMPTS}`))
      .returning({ id: outboxMessages.id, attempts: outboxMessages.attempts });
    if (!row) return null;

    if (failure.kind === "global") {
      await pauseMessaging(tx, failed.errorCode, failure.category);
      return { outboxId: row.id, delayMs: null };
    }
    return {
      outboxId: row.id,
      delayMs: failure.kind === "pair_rate" ? pairRetryDelay(row.attempts) : backoffDelay(row.attempts),
    };
  });
}

/** Sent messages with a recent failed status, in case a crash stopped the webhook from settling them. */
export async function recentlyFailedWamids(now: Date): Promise<string[]> {
  const rows = await db()
    .select({ wamid: messageStatuses.wamid })
    .from(messageStatuses)
    .innerJoin(outboxMessages, eq(outboxMessages.wamid, messageStatuses.wamid))
    .where(
      and(
        eq(messageStatuses.status, "failed"),
        eq(outboxMessages.state, "sent"),
        gt(outboxMessages.sentAt, new Date(now.getTime() - 60 * 60_000)),
      ),
    );
  return rows.map((row) => row.wamid);
}
