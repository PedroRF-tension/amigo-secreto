import "server-only";
import { and, asc, count, eq, ne } from "drizzle-orm";
import { db, schema, type Tx } from "@/db";
import { deleteStatusesOf } from "@/domain/message-cleanup";
import { safeTransaction, withLockedEvent } from "./lock";
import {
  autoDrawError,
  cleanOptionList,
  cleanText,
  deadlineError,
  eventNameError,
  failure,
  lastOptionError,
  optionListError,
  optionTitleError,
  organizerNameError,
  scheduleError,
  tooManyOptionsError,
  type OptionKind,
  type Result,
} from "./rules";

const { events, outboxMessages, people, priceRanges, variationVotes, variations } = schema;

export interface EventInput {
  name: string;
  organizerName: string;
  variations: string[];
  priceRanges: string[];
  deadlineAt: Date | null;
  autoDraw: boolean;
}

/** What the wizard submits. The list's order is the options' order: for Price Ranges, ascending. */
export async function createEvent(input: EventInput, now = new Date()): Promise<Result<{ eventId: string }>> {
  const error =
    eventNameError(input.name) ??
    organizerNameError(input.organizerName) ??
    optionListError("variation", input.variations) ??
    optionListError("priceRange", input.priceRanges) ??
    scheduleError(input.deadlineAt, input.autoDraw, now);
  if (error) return failure(error);

  const eventId = await safeTransaction(async (tx) => {
    const [event] = await tx
      .insert(events)
      .values({
        name: cleanText(input.name),
        organizerName: cleanText(input.organizerName),
        deadlineAt: input.deadlineAt,
        autoDraw: input.autoDraw,
      })
      .returning({ id: events.id });

    await tx
      .insert(variations)
      .values(cleanOptionList(input.variations).map((label, position) => ({ eventId: event.id, label, position })));
    await tx
      .insert(priceRanges)
      .values(cleanOptionList(input.priceRanges).map((label, position) => ({ eventId: event.id, label, position })));
    return event.id;
  });
  return { ok: true, eventId };
}

/** The names go out on every invite, so they stop changing once invites have. */
export function updateEventDetails(
  eventId: string,
  details: { name: string; organizerName: string },
): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "draft") return failure("Depois do envio do formulário, o nome e a organização não mudam.");
    const error = eventNameError(details.name) ?? organizerNameError(details.organizerName);
    if (error) return failure(error);

    await tx
      .update(events)
      .set({ name: cleanText(details.name), organizerName: cleanText(details.organizerName), updatedAt: new Date() })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}

function sameMinute(a: Date | null, b: Date | null): boolean {
  if (!a || !b) return a === b;
  return Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
}

/**
 * The deadline can always change. After invites, auto-draw only changes by clearing the deadline it
 * needs. A deadline left as it was is fine even if it has passed: the form shows it to the minute.
 */
export function updateSchedule(
  eventId: string,
  schedule: { deadlineAt: Date | null; autoDraw: boolean },
  now = new Date(),
): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    const invited = event.stage !== "draft";
    const { deadlineAt } = schedule;
    if (invited && deadlineAt && schedule.autoDraw !== event.autoDraw) {
      return failure("Depois do envio do formulário, o sorteio automático não muda.");
    }

    const autoDraw = invited ? Boolean(deadlineAt) && event.autoDraw : schedule.autoDraw;
    const unchanged = sameMinute(event.deadlineAt, deadlineAt);
    const error = autoDrawError(deadlineAt, autoDraw) ?? (unchanged ? null : deadlineError(deadlineAt, now));
    if (error) return failure(error);

    await tx
      .update(events)
      .set({ deadlineAt: unchanged ? event.deadlineAt : deadlineAt, autoDraw, updatedAt: new Date() })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}

/** Both option tables have the same shape; only the Variation's type is named here. */
function optionTable(kind: OptionKind) {
  return (kind === "variation" ? variations : priceRanges) as typeof variations;
}

function optionsOf(tx: Tx, kind: OptionKind, eventId: string) {
  const table = optionTable(kind);
  return tx.select().from(table).where(eq(table.eventId, eventId)).orderBy(asc(table.position));
}

const FROZEN_AFTER_DRAW = "Depois do sorteio, as opções não mudam.";
const OPTION_GONE = "Essa opção não existe mais.";

export function addOption(eventId: string, kind: OptionKind, label: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "drawn") return failure(FROZEN_AFTER_DRAW);
    const current = await optionsOf(tx, kind, eventId);
    const error =
      tooManyOptionsError(kind, current.length + 1) ?? optionTitleError(kind, label, current.map((o) => o.label));
    if (error) return failure(error);

    const position = Math.max(-1, ...current.map((o) => o.position)) + 1;
    await tx.insert(optionTable(kind)).values({ eventId, label: cleanText(label), position });
    return { ok: true };
  });
}

export function renameOption(eventId: string, kind: OptionKind, optionId: string, label: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "drawn") return failure(FROZEN_AFTER_DRAW);
    const current = await optionsOf(tx, kind, eventId);
    if (!current.some((o) => o.id === optionId)) return failure(OPTION_GONE);
    const others = current.filter((o) => o.id !== optionId).map((o) => o.label);
    const error = optionTitleError(kind, label, others);
    if (error) return failure(error);

    const table = optionTable(kind);
    await tx.update(table).set({ label: cleanText(label) }).where(eq(table.id, optionId));
    return { ok: true };
  });
}

/**
 * Position is what "lowest" means in a tie, so it stays open after invites: an option added then has
 * to be able to reach its place in the ascending order.
 */
export function moveOption(
  eventId: string,
  kind: OptionKind,
  optionId: string,
  direction: "up" | "down",
): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "drawn") return failure(FROZEN_AFTER_DRAW);
    const current = await optionsOf(tx, kind, eventId);
    const index = current.findIndex((o) => o.id === optionId);
    if (index < 0) return failure(OPTION_GONE);
    const neighbor = current[direction === "up" ? index - 1 : index + 1];
    if (!neighbor) return { ok: true };

    const table = optionTable(kind);
    await tx.update(table).set({ position: neighbor.position }).where(eq(table.id, optionId));
    await tx.update(table).set({ position: current[index].position }).where(eq(table.id, neighbor.id));
    return { ok: true };
  });
}

async function hasVotes(tx: Tx, kind: OptionKind, optionId: string): Promise<boolean> {
  const rows =
    kind === "variation"
      ? await tx.select({ id: variationVotes.personId }).from(variationVotes).where(eq(variationVotes.variationId, optionId)).limit(1)
      : await tx.select({ id: people.id }).from(people).where(eq(people.priceVoteId, optionId)).limit(1);
  return rows.length > 0;
}

export function removeOption(eventId: string, kind: OptionKind, optionId: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage === "drawn") return failure(FROZEN_AFTER_DRAW);
    const current = await optionsOf(tx, kind, eventId);
    if (!current.some((o) => o.id === optionId)) return failure(OPTION_GONE);
    if (current.length === 1) return failure(lastOptionError(kind));

    // The overrides have no foreign key, so nothing else stops them pointing at a removed option.
    const override = kind === "variation" ? event.variationOverrideId : event.priceRangeOverrideId;
    if (override === optionId) return failure("Essa opção é a escolha manual. Troque a escolha antes de remover.");
    if (await hasVotes(tx, kind, optionId)) return failure("Essa opção já tem votos e não pode ser removida.");

    const table = optionTable(kind);
    await tx.delete(table).where(eq(table.id, optionId));
    return { ok: true };
  });
}

/** Each option with its vote count, which decides whether the panel offers to remove it. */
export async function listOptionsForEditing(eventId: string) {
  const [variationRows, priceRangeRows] = await Promise.all([
    db()
      .select({ id: variations.id, label: variations.label, votes: count(variationVotes.personId) })
      .from(variations)
      .leftJoin(variationVotes, eq(variationVotes.variationId, variations.id))
      .where(eq(variations.eventId, eventId))
      .groupBy(variations.id)
      .orderBy(asc(variations.position)),
    db()
      .select({ id: priceRanges.id, label: priceRanges.label, votes: count(people.id) })
      .from(priceRanges)
      .leftJoin(people, eq(people.priceVoteId, priceRanges.id))
      .where(eq(priceRanges.eventId, eventId))
      .groupBy(priceRanges.id)
      .orderBy(asc(priceRanges.position)),
  ]);
  return { variations: variationRows, priceRanges: priceRangeRows };
}

export type EditableOption = Awaited<ReturnType<typeof listOptionsForEditing>>["variations"][number];

/** How many People can no longer tick a new option, since their first submission is final. */
export async function countAnswered(eventId: string): Promise<number> {
  const [row] = await db()
    .select({ answered: count() })
    .from(people)
    .where(and(eq(people.eventId, eventId), ne(people.answerStatus, "none")));
  return row.answered;
}

/**
 * Deletes everything the Event owns. Statuses don't cascade, so they go first. People go before the
 * Event because votes hold a RESTRICT on the options: the cascade alone only works while Postgres
 * happens to fire the people constraint before the options' ones.
 */
export function deleteEvent(eventId: string): Promise<Result> {
  return withLockedEvent(eventId, async (tx) => {
    await deleteStatusesOf(tx, eq(outboxMessages.eventId, eventId));
    await tx.delete(people).where(eq(people.eventId, eventId));
    await tx.delete(events).where(eq(events.id, eventId));
    return { ok: true };
  });
}
