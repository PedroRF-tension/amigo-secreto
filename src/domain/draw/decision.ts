import { lowestTied, tally, type Tally, type TallySnapshot } from "@/domain/tally";
import { MIN_PEOPLE_IN_CHAIN, type Rng } from "./chain";

export type DrawBlocker = "variation_tied" | "no_variation" | "price_range_tied" | "no_price_range" | "too_few_eligible";

/** Shown to the admin, under the draw button and in the auto-draw's banner. */
export const DRAW_BLOCKER_TEXT: Record<DrawBlocker, string> = {
  variation_tied: "Há um empate na variação. Escolha uma das empatadas na aba Votos.",
  no_variation: "Ninguém marcou uma variação. Escolha uma na aba Votos.",
  price_range_tied: "Há um empate na faixa de preço. Escolha uma das empatadas na aba Votos.",
  no_price_range: "Nenhuma faixa de preço recebeu voto. Escolha uma na aba Votos.",
  too_few_eligible: `O sorteio precisa de pelo menos ${MIN_PEOPLE_IN_CHAIN} pessoas participando.`,
};

/** What stops this Tally from going to a draw, or null when it can. */
export function drawBlocker(result: Tally): DrawBlocker | null {
  const { variation, priceRange, eligibleIds } = result;
  if (variation.winnerId === null) return variation.tied.length > 0 ? "variation_tied" : "no_variation";
  if (priceRange.winnerId === null) return priceRange.tied.length > 0 ? "price_range_tied" : "no_price_range";
  return eligibleIds.length < MIN_PEOPLE_IN_CHAIN ? "too_few_eligible" : null;
}

/**
 * The auto-draw's tally: nobody is there to settle a tie, so it picks a random Variation and the lowest
 * tied Price Range. The Variation goes first because only votes from people in it count for the price.
 */
export function tallyWithTiesBroken(snapshot: TallySnapshot, rng: Rng): Tally {
  const first = tally(snapshot);
  const { tied } = first.variation;
  const picked =
    first.variation.winnerId === null && tied.length > 0
      ? tally({ ...snapshot, variationOverrideId: tied[rng(tied.length)] })
      : first;

  const lowest = picked.priceRange.winnerId === null ? lowestTied(picked.priceRange) : null;
  if (lowest === null) return picked;
  return tally({
    ...snapshot,
    variationOverrideId: picked.variation.winnerId,
    priceRangeOverrideId: lowest,
  });
}
