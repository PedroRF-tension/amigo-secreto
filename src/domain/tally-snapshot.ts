import { asc, eq } from "drizzle-orm";
import { schema, type DbOrTx } from "@/db";
import type { TallySnapshot } from "./tally";

const { people, priceRanges, variationVotes, variations } = schema;

/**
 * Reads what `tally` decides on, and nothing else, so it's safe to hand to the browser. Pass the
 * transaction holding the Event lock to get a count that can't move, as the draw must. Every list has a
 * set order, so page data only changes when the facts do: the no-leak test relies on that.
 */
export async function loadTallySnapshot(
  conn: DbOrTx,
  event: { id: string; variationOverrideId: string | null; priceRangeOverrideId: string | null },
): Promise<TallySnapshot> {
  const variationRows = await conn
    .select({ id: variations.id, position: variations.position })
    .from(variations)
    .where(eq(variations.eventId, event.id))
    .orderBy(asc(variations.position));
  const priceRows = await conn
    .select({ id: priceRanges.id, position: priceRanges.position })
    .from(priceRanges)
    .where(eq(priceRanges.eventId, event.id))
    .orderBy(asc(priceRanges.position));
  const personRows = await conn
    .select({
      id: people.id,
      answerStatus: people.answerStatus,
      override: people.override,
      priceVoteId: people.priceVoteId,
      removedFromDrawAt: people.removedFromDrawAt,
    })
    .from(people)
    .where(eq(people.eventId, event.id))
    .orderBy(asc(people.createdAt), asc(people.id));
  const votes = await conn
    .select({ personId: variationVotes.personId, variationId: variationVotes.variationId })
    .from(variationVotes)
    .innerJoin(people, eq(people.id, variationVotes.personId))
    .where(eq(people.eventId, event.id))
    .orderBy(asc(variationVotes.personId), asc(variationVotes.variationId));

  return {
    variations: variationRows,
    priceRanges: priceRows,
    people: personRows.map(({ removedFromDrawAt, ...person }) => ({
      ...person,
      removed: removedFromDrawAt !== null,
      ticks: votes.filter((vote) => vote.personId === person.id).map((vote) => vote.variationId),
    })),
    variationOverrideId: event.variationOverrideId,
    priceRangeOverrideId: event.priceRangeOverrideId,
  };
}
