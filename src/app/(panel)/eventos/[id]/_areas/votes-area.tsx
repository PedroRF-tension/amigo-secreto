import { Persons } from "@gravity-ui/icons";
import { EmptyState } from "@heroui-pro/react";
import { db } from "@/db";
import { listPeople, listPriceRanges, listVariations, type EventRow } from "@/domain/events/queries";
import { displayName, nameForResult } from "@/domain/people/display-name";
import { loadTallySnapshot } from "@/domain/tally-snapshot";
import { VotesReview } from "./votes-review";

export async function VotesArea({ event }: { event: EventRow }) {
  const drawn = event.stage === "drawn";
  const [variations, priceRanges, people, snapshot] = await Promise.all([
    listVariations(event.id),
    listPriceRanges(event.id),
    listPeople(event.id),
    // After the draw the choices are frozen, including any random tie-break.
    loadTallySnapshot(
      db(),
      drawn
        ? {
            id: event.id,
            variationOverrideId: event.chosenVariationId,
            priceRangeOverrideId: event.chosenPriceRangeId,
          }
        : event,
    ),
  ]);

  if (people.length === 0) {
    return (
      <EmptyState>
        <EmptyState.Header>
          <EmptyState.Media variant="icon">
            <Persons />
          </EmptyState.Media>
          <EmptyState.Title>Ninguém para apurar</EmptyState.Title>
          <EmptyState.Description>A apuração aparece quando houver pessoas no evento.</EmptyState.Description>
        </EmptyState.Header>
      </EmptyState>
    );
  }

  return (
    <VotesReview
      eventId={event.id}
      names={Object.fromEntries(
        people.map((p) => {
          // A nickname typed in the panel doesn't count: whoever draws them receives this name, so the admin confirms it.
          const needsName = nameForResult(p) === null;
          return [
            p.id,
            {
              name: displayName(p),
              needsName,
              panelName: needsName ? p.panelName : null,
              notParticipating: p.answerStatus === "declined",
            },
          ];
        }),
      )}
      priceRanges={priceRanges.map(({ id, label }) => ({ id, label }))}
      snapshot={snapshot}
      stage={event.stage}
      variations={variations.map(({ id, label }) => ({ id, label }))}
    />
  );
}
