/**
 * The Tally: a pure, live count. Nothing here touches the database, so the panel can rerun it in the
 * browser as the admin taps, and the draw (#6) reads the same answer under its lock.
 */

import type { AnswerStatus } from "./answers";

export interface TallyOption {
  id: string;
  /** Ascending, as set in the wizard. */
  position: number;
}

export interface TallyPerson {
  id: string;
  answerStatus: AnswerStatus;
  override: "include" | "exclude" | null;
  /** The Variations this person ticked. */
  ticks: string[];
  priceVoteId: string | null;
  /** A chain repair took them out after the draw. Their votes still decided it, and it's not an override. */
  removed?: boolean;
}

export interface TallySnapshot {
  variations: TallyOption[];
  priceRanges: TallyOption[];
  people: TallyPerson[];
  variationOverrideId: string | null;
  priceRangeOverrideId: string | null;
}

export interface OptionCount {
  id: string;
  votes: number;
}

export interface Decision {
  /** Every option, ascending. */
  counts: OptionCount[];
  /** What the votes alone say, ascending. Empty when nobody voted. */
  leaders: string[];
  /** The leaders when there are at least two, otherwise empty. Stays exposed after the admin picks. */
  tied: string[];
  /** The admin's pick, kept apart from the count. Null when none, or its option no longer exists. */
  overrideId: string | null;
  /** True when the pick isn't among the leaders. */
  overrideDisagrees: boolean;
  /** The pick if any, otherwise the sole leader. Null on an unsettled tie or when nobody voted. */
  winnerId: string | null;
}

/**
 * Why someone is in or out. `awaiting_winner` means they answered but there's no winning Variation yet,
 * so they can't be placed.
 */
export type PersonReason =
  | "ticked"
  | "forced"
  | "awaiting_winner"
  | "no_tick"
  | "no_answer"
  | "excluded"
  | "removed";

export interface PersonOutcome {
  id: string;
  eligible: boolean;
  reason: PersonReason;
}

export interface Tally {
  variation: Decision;
  priceRange: Decision;
  /**
   * True while the Variation is undecided. The Price Range's counts then come from everyone in the tied
   * Variations, for the panel to show, and decide nothing: only a pick or a sole option can win.
   */
  priceRangeIsProvisional: boolean;
  /** One entry per person, in the snapshot's order. */
  people: PersonOutcome[];
  /** Who enters the draw: force-included, or answered and ticked the winner, and not excluded. */
  eligibleIds: string[];
  /** Answered but didn't tick the winner: these get the Left-out notice. Excluded people get nothing. */
  leftOutIds: string[];
}

function decide(
  options: TallyOption[],
  pickedId: string | null,
  votesFor: (optionId: string) => number,
  { soleOptionWins = false } = {},
): Decision {
  const counts = [...options]
    .sort((a, b) => a.position - b.position)
    .map(({ id }) => ({ id, votes: votesFor(id) }));
  const top = Math.max(0, ...counts.map((c) => c.votes));
  // The form skips the price step when there's only one, so that one wins without any votes.
  const leaders =
    soleOptionWins && counts.length === 1
      ? [counts[0].id]
      : top === 0
        ? []
        : counts.filter((c) => c.votes === top).map((c) => c.id);
  const overrideId = counts.some((c) => c.id === pickedId) ? pickedId : null;
  return {
    counts,
    leaders,
    tied: leaders.length > 1 ? leaders : [],
    overrideId,
    overrideDisagrees: overrideId !== null && leaders.length > 0 && !leaders.includes(overrideId),
    winnerId: overrideId ?? (leaders.length === 1 ? leaders[0] : null),
  };
}

/** "Lowest" means the first in the wizard's ascending order. The auto-draw's tie-break for a Price Range. */
export function lowestTied(decision: Decision): string | null {
  return decision.tied[0] ?? null;
}

function outcomeOf(person: TallyPerson, winnerId: string | null): PersonOutcome {
  const { id } = person;
  if (person.removed) return { id, eligible: false, reason: "removed" };
  if (person.override === "exclude") return { id, eligible: false, reason: "excluded" };
  if (person.override === "include") return { id, eligible: true, reason: "forced" };
  if (person.answerStatus !== "participating") return { id, eligible: false, reason: "no_answer" };
  if (winnerId === null) return { id, eligible: false, reason: "awaiting_winner" };
  return person.ticks.includes(winnerId)
    ? { id, eligible: true, reason: "ticked" }
    : { id, eligible: false, reason: "no_tick" };
}

export function tally(snapshot: TallySnapshot): Tally {
  // Only someone's own answer carries votes, and excluding filters them without deleting them.
  const voters = snapshot.people.filter((p) => p.answerStatus === "participating" && p.override !== "exclude");
  const variation = decide(
    snapshot.variations,
    snapshot.variationOverrideId,
    (id) => voters.filter((p) => p.ticks.includes(id)).length,
  );

  const people = snapshot.people.map((p) => outcomeOf(p, variation.winnerId));
  const eligibleIds = people.filter((p) => p.eligible).map((p) => p.id);

  // Being forced in counts the price vote someone really cast, and adds none for who never answered.
  const isIn = (p: TallyPerson) => p.removed || eligibleIds.includes(p.id);
  const votesFrom = (counted: TallyPerson[]) => (id: string) => counted.filter((p) => p.priceVoteId === id).length;
  const isProvisional = variation.winnerId === null;
  const priceRange = decide(
    snapshot.priceRanges,
    snapshot.priceRangeOverrideId,
    votesFrom(isProvisional ? [] : voters.filter(isIn)),
    { soleOptionWins: true },
  );
  const provisionalVotes = votesFrom(voters.filter((p) => isIn(p) || p.ticks.some((id) => variation.tied.includes(id))));

  return {
    variation,
    priceRange: isProvisional
      ? { ...priceRange, counts: priceRange.counts.map(({ id }) => ({ id, votes: provisionalVotes(id) })) }
      : priceRange,
    priceRangeIsProvisional: isProvisional,
    people,
    eligibleIds,
    leftOutIds: people.filter((p) => p.reason === "no_tick").map((p) => p.id),
  };
}
