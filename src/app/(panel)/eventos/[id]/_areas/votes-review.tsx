"use client";

import { Alert } from "@heroui/react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useOptimistic, useState, useTransition } from "react";
import type { WinnerKind } from "@/domain/overrides";
import type { Stage } from "@/domain/stage";
import { tally, type TallyPerson, type TallySnapshot } from "@/domain/tally";
import { overridePerson, overrideWinner } from "../_actions/overrides";
import { attempt } from "../_components/attempt";
import { NameDialog, type PersonName } from "./votes-name-dialog";
import { PeopleReview } from "./votes-people";
import { isOpenTie, WinnerBlock, type OptionLabel } from "./votes-winner-block";

const POLL_MS = 15_000;

const DECIDED_AT_DRAW = "Definida no sorteio.";

type Change =
  | { type: "person"; personId: string; override: TallyPerson["override"] }
  | { type: "winner"; kind: WinnerKind; optionId: string | null };

function applyChange(snapshot: TallySnapshot, change: Change): TallySnapshot {
  if (change.type === "person") {
    return {
      ...snapshot,
      people: snapshot.people.map((p) => (p.id === change.personId ? { ...p, override: change.override } : p)),
    };
  }
  return change.kind === "variation"
    ? { ...snapshot, variationOverrideId: change.optionId }
    : { ...snapshot, priceRangeOverrideId: change.optionId };
}

/** Answers keep arriving and the sweep can close the form, so the count refreshes on its own. */
function useLiveRefresh(enabled: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [enabled, router]);
}

/**
 * The review screen: who won, is it settled, and who's in or out. It reruns the pure Tally in the browser
 * against the admin's taps, so everything moves at once, and the server's answer replaces this when the
 * action comes back.
 */
export function VotesReview({
  eventId,
  stage,
  snapshot,
  variations,
  priceRanges,
  names,
}: {
  eventId: string;
  stage: Stage;
  snapshot: TallySnapshot;
  variations: OptionLabel[];
  priceRanges: OptionLabel[];
  names: Record<string, PersonName>;
}) {
  const isReadOnly = stage === "drawn";
  const isFormOpen = stage === "collecting";
  useLiveRefresh(!isReadOnly);

  const [current, applyOptimistic] = useOptimistic(snapshot, applyChange);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string>();
  const [naming, setNaming] = useState<string | null>(null);
  const [namingError, setNamingError] = useState<string>();
  const result = useMemo(() => tally(current), [current]);

  function askForName(personId: string) {
    setError(undefined);
    setNamingError(undefined);
    setNaming(personId);
  }

  function changePerson(personId: string, override: TallyPerson["override"]) {
    // Only an include needs a name. Undoing one goes straight through.
    if (override === "include" && names[personId]?.needsName) {
      askForName(personId);
      return;
    }
    startTransition(async () => {
      applyOptimistic({ type: "person", personId, override });
      const { error: failure, code } = await attempt(() => overridePerson({ eventId, personId, override }));
      // This page thought they had a name, and it's out of date. Asking is the fix, not an error.
      if (code === "name_required") askForName(personId);
      else setError(failure);
    });
  }

  function submitName(name: string) {
    if (naming === null) return;
    const personId = naming;
    startTransition(async () => {
      applyOptimistic({ type: "person", personId, override: "include" });
      const { error: failure } = await attempt(() =>
        overridePerson({ eventId, personId, override: "include", name }),
      );
      setNamingError(failure);
      if (!failure) setNaming(null);
    });
  }

  function pickWinner(kind: WinnerKind, optionId: string | null) {
    startTransition(async () => {
      applyOptimistic({ type: "winner", kind, optionId });
      setError((await attempt(() => overrideWinner({ eventId, kind, optionId }))).error);
    });
  }

  const isVariationTied = result.variation.tied.length > 0;
  const namingPerson = naming ? names[naming] : undefined;

  return (
    <div className="flex flex-col gap-4">
      {isFormOpen && (
        <p className="text-muted text-sm">
          O formulário segue aberto, então os números ainda podem mudar. Suas escolhas já ficam guardadas.
        </p>
      )}
      {error && (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{error}</Alert.Title>
          </Alert.Content>
        </Alert>
      )}

      <WinnerBlock
        decision={result.variation}
        isFormOpen={isFormOpen}
        isReadOnly={isReadOnly}
        note={
          isReadOnly
            ? DECIDED_AT_DRAW
            : isFormOpen && isOpenTie(result.variation)
              ? "Empate por enquanto. Se continuar assim, você escolhe depois de fechar o formulário."
              : "Ganha a mais marcada. Quem não marcou fica de fora."
        }
        options={variations}
        title="Variação"
        onPick={(optionId) => pickWinner("variation", optionId)}
      />
      <WinnerBlock
        decision={result.priceRange}
        isFormOpen={isFormOpen}
        isProvisional={result.priceRangeIsProvisional && isVariationTied}
        isReadOnly={isReadOnly}
        note={
          isReadOnly
            ? DECIDED_AT_DRAW
            : !result.priceRangeIsProvisional
              ? isFormOpen && isOpenTie(result.priceRange)
                ? "Empate por enquanto, contando só os votos de quem está na variação."
                : "Contam só os votos de quem está na variação."
              : isVariationTied
                ? "Por enquanto, contam os votos de quem marcou as variações empatadas."
                : "Ainda não há votos."
        }
        options={priceRanges}
        title="Faixa de preço"
        onPick={(optionId) => pickWinner("priceRange", optionId)}
      />

      <PeopleReview
        isFormOpen={isFormOpen}
        isReadOnly={isReadOnly}
        names={names}
        outcomes={result.people}
        overrides={new Map(current.people.map((p) => [p.id, p.override]))}
        winnerLabel={variations.find((v) => v.id === result.variation.winnerId)?.label}
        onChange={changePerson}
      />

      {namingPerson && (
        <NameDialog
          // A fresh field for each person, so one person's name never carries over to the next.
          key={naming}
          error={namingError}
          isPending={isPending}
          person={namingPerson}
          onCancel={() => setNaming(null)}
          onSubmit={submitName}
        />
      )}
    </div>
  );
}
