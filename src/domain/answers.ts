import { and, asc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import type { FlowCommit, FlowState } from "@/whatsapp/flow/step";
import { lockEvent } from "./events/lock";

const { events, people, priceRanges, variationVotes, variations } = schema;

/**
 * The column's values. Nobody can decline any more, but the enum is expand-only and old rows may still say
 * "declined". The logic only ever asks whether someone is "participating", so those rows count as not
 * participating.
 */
export type AnswerStatus = (typeof schema.answerStatus.enumValues)[number];

export interface LockedFlowState {
  personId: string;
  state: FlowState;
  /** How long this request waited for the Event's row, in ms. */
  lockMs: number;
}

/**
 * Loads what the form needs under a row lock on the Event, or null for an unknown token. The lock order
 * settles a submit racing a close (docs/adr/0003): whoever takes the row second waits, then reads what the
 * first committed. So anything that moves an Event's stage must hold this row while it does, which a plain
 * UPDATE on it already does.
 */
export async function lockFlowState(tx: Tx, flowToken: string): Promise<LockedFlowState | null> {
  const [owner] = await tx
    .select({ id: people.id, eventId: people.eventId })
    .from(people)
    .where(eq(people.flowToken, flowToken))
    .limit(1);
  if (!owner) return null;

  const lockStartedAt = performance.now();
  const event = await lockEvent(tx, owner.eventId);
  const lockMs = Math.round(performance.now() - lockStartedAt);
  // Read after the lock, so a submission that was holding it is visible here.
  const [person] = await tx
    .select({ answerStatus: people.answerStatus, override: people.override, openedAt: people.openedAt })
    .from(people)
    .where(eq(people.id, owner.id))
    .limit(1);
  if (!event || !person) return null;

  const variationRows = await tx
    .select({ id: variations.id, label: variations.label })
    .from(variations)
    .where(eq(variations.eventId, owner.eventId))
    .orderBy(asc(variations.position));
  const priceRangeRows = await tx
    .select({ id: priceRanges.id, label: priceRanges.label })
    .from(priceRanges)
    .where(eq(priceRanges.eventId, owner.eventId))
    .orderBy(asc(priceRanges.position));

  const { name, organizerName, stage } = event;
  return {
    personId: owner.id,
    state: { event: { name, organizerName, stage }, person, variations: variationRows, priceRanges: priceRangeRows },
    lockMs,
  };
}

/** Applies what flowStep decided, in the transaction that holds the Event lock. */
export async function applyFlowCommit(tx: Tx, personId: string, commit: FlowCommit, now: Date): Promise<void> {
  const thisPerson = eq(people.id, personId);
  if (commit.type === "open") {
    await tx.update(people).set({ openedAt: now }).where(and(thisPerson, isNull(people.openedAt)));
    return;
  }

  // WhatsApp may never have sent INIT, and an Answer can't exist without the form having opened.
  const answered = {
    answeredAt: now,
    fullName: commit.name,
    openedAt: sql`coalesce(${people.openedAt}, ${now.toISOString()}::timestamptz)`,
  };
  await tx
    .update(people)
    .set({
      ...answered,
      answerStatus: "participating",
      observation: commit.observation,
      priceVoteId: commit.priceRangeId,
    })
    .where(thisPerson);
  await tx.insert(variationVotes).values(commit.variationIds.map((variationId) => ({ personId, variationId })));
}

export interface FlowIdentity {
  waId?: string;
  businessScopedId?: string;
  profileName?: string;
}

/**
 * Stores who a Flow reply came from. This is all `nfm_reply` may do: it can't refuse a late submission and
 * it replays for up to 7 days, so it never touches answer state (docs/adr/0003). What a reply leaves out
 * stays as it was.
 */
export async function captureFlowIdentity(flowToken: string, identity: FlowIdentity): Promise<void> {
  const { waId, businessScopedId, profileName } = identity;
  if (!waId && !businessScopedId && !profileName) return;
  await db()
    .update(people)
    .set({
      ...(waId && { waId }),
      ...(businessScopedId && { businessScopedId }),
      ...(profileName && { profileName }),
    })
    .where(eq(people.flowToken, flowToken));
}

export type FormProgress = "not_opened" | "opened" | "completed";

export function formProgress(person: { answerStatus: AnswerStatus; openedAt: Date | null }): FormProgress {
  if (person.answerStatus === "participating") return "completed";
  return person.openedAt ? "opened" : "not_opened";
}

/**
 * The panel's view of one person. Columns are named on purpose: `flow_token` is that person's credential,
 * and this ends up in page data.
 */
export async function getPersonAnswer(eventId: string, personId: string) {
  const [person] = await db()
    .select({
      eventName: events.name,
      phone: people.phone,
      panelName: people.panelName,
      nameOverride: people.nameOverride,
      fullName: people.fullName,
      observation: people.observation,
      answerStatus: people.answerStatus,
      answeredAt: people.answeredAt,
      openedAt: people.openedAt,
      override: people.override,
      removedFromDrawAt: people.removedFromDrawAt,
      priceRange: priceRanges.label,
    })
    .from(people)
    .innerJoin(events, eq(events.id, people.eventId))
    .leftJoin(priceRanges, eq(priceRanges.id, people.priceVoteId))
    .where(and(eq(people.id, personId), eq(people.eventId, eventId)))
    .limit(1);
  if (!person) return null;

  const votes = await db()
    .select({ label: variations.label })
    .from(variationVotes)
    .innerJoin(variations, eq(variations.id, variationVotes.variationId))
    .where(eq(variationVotes.personId, personId))
    .orderBy(asc(variations.position));

  return { ...person, votes: votes.map((vote) => vote.label) };
}

/**
 * Claims the one confirmation a person gets for their Answer, or null when there's nothing to confirm: no
 * Answer yet, or already claimed. Atomic, because `nfm_reply` duplicates, replays and can race itself.
 */
export async function claimAnswerConfirmation(
  flowToken: string,
  now = new Date(),
): Promise<{ phone: string; eventName: string } | null> {
  const [claimed] = await db()
    .update(people)
    .set({ confirmationSentAt: now })
    .where(
      and(eq(people.flowToken, flowToken), eq(people.answerStatus, "participating"), isNull(people.confirmationSentAt)),
    )
    .returning({ phone: people.phone, eventId: people.eventId });
  if (!claimed) return null;

  const [event] = await db().select({ name: events.name }).from(events).where(eq(events.id, claimed.eventId));
  return { phone: claimed.phone, eventName: event.name };
}

/**
 * The flow tokens of Answers nobody has confirmed, oldest first, for when `nfm_reply` never came. The
 * confirmation promises news of the draw, so this leaves out Events already drawn and people excluded.
 */
export async function unconfirmedAnswers(answeredBefore: Date, limit: number): Promise<string[]> {
  const rows = await db()
    .select({ flowToken: people.flowToken })
    .from(people)
    .innerJoin(events, eq(events.id, people.eventId))
    .where(
      and(
        eq(people.answerStatus, "participating"),
        isNull(people.confirmationSentAt),
        lt(people.answeredAt, answeredBefore),
        inArray(events.stage, ["collecting", "closed"]),
        or(isNull(people.override), ne(people.override, "exclude")),
      ),
    )
    .orderBy(asc(people.answeredAt))
    .limit(limit);
  return rows.map((row) => row.flowToken);
}
