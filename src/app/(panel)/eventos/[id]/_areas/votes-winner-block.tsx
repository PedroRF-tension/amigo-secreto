"use client";

import { TriangleExclamationFill } from "@gravity-ui/icons";
import { Button, Card, Chip, ProgressBar, Radio, RadioGroup } from "@heroui/react";
import type { Decision } from "@/domain/tally";
import { pluralize } from "@/lib/format";

export interface OptionLabel {
  id: string;
  label: string;
}

/** On a closed form someone has to settle a tie. On an open one it can still change by itself. */
export const isOpenTie = (decision: Decision) => decision.tied.length > 0 && decision.overrideId === null;

/** ProgressBar's neutral fill is the foreground color, which would outweigh the winner's. */
const QUIET_BAR = "[--progress-bar-fill:color-mix(in_oklab,var(--muted)_55%,transparent)]";

/** The block's one message. `warning` is set when the admin should look: it leads, with the icon. */
function blockNote(
  decision: Decision,
  { isReadOnly, isFormOpen, note, labelOf }: { isReadOnly: boolean; isFormOpen: boolean; note: string; labelOf: (id: string) => string | undefined },
): { warning?: string; text: string } {
  if (isReadOnly) return { text: note };
  if (decision.overrideDisagrees) {
    return {
      warning: "Sua escolha difere da apuração.",
      text: `Pelos votos, ${decision.leaders.length > 1 ? "há empate entre " : "ganharia "}${decision.leaders.map(labelOf).join(" e ")}.`,
    };
  }
  if (isOpenTie(decision) && !isFormOpen) {
    return { warning: "Empate.", text: "Escolha uma das opções empatadas para decidir." };
  }
  if (decision.tied.length > 0 && decision.overrideId !== null) return { text: "Empate nos votos, decidido por você." };
  return { text: note };
}

/** Variation or Price Range: tapping an option picks it, and the bars show how the votes stand at a glance. */
export function WinnerBlock({
  title,
  note,
  isProvisional = false,
  options,
  decision,
  isReadOnly,
  isFormOpen,
  onPick,
}: {
  title: string;
  /** What the message says when nothing needs the admin's attention. */
  note: string;
  isProvisional?: boolean;
  options: OptionLabel[];
  decision: Decision;
  isReadOnly: boolean;
  isFormOpen: boolean;
  onPick: (optionId: string | null) => void;
}) {
  const labelOf = (id: string) => options.find((o) => o.id === id)?.label;
  const soleLeader = decision.leaders.length === 1 ? decision.leaders[0] : null;
  const needsPick = !isReadOnly && !isFormOpen && isOpenTie(decision);
  const { warning, text } = blockNote(decision, { isReadOnly, isFormOpen, note, labelOf });
  // The longest bar fills the track, so the gaps between options read at once even with few votes.
  const mostVotes = Math.max(1, ...decision.counts.map((c) => c.votes));

  return (
    <section aria-label={title}>
      <Card className="gap-2 p-0">
        <Card.Header className="gap-1 px-4 pt-4">
          <div className="flex items-center gap-2">
            <Card.Title className="font-semibold">{title}</Card.Title>
            {isProvisional && (
              <Chip size="sm" variant="soft">
                Provisório
              </Chip>
            )}
          </div>
          {warning ? (
            <div className="flex items-start gap-2 text-sm">
              <TriangleExclamationFill aria-hidden className="text-warning mt-0.5 size-4 shrink-0" />
              <p className="min-w-0 break-words">
                <span className="font-medium">{warning}</span> <span className="text-muted">{text}</span>
              </p>
            </div>
          ) : (
            <p className="text-muted text-sm break-words">{text}</p>
          )}
        </Card.Header>
        <RadioGroup
          aria-label={title}
          className="gap-0 pb-2"
          isReadOnly={isReadOnly}
          value={decision.winnerId}
          variant="secondary"
          onChange={(value) => onPick(value === soleLeader ? null : value)}
        >
          {decision.counts.map(({ id, votes }) => {
            const isWinner = decision.winnerId === id;
            const isPick = !isReadOnly && decision.overrideId === id;
            const barColor = isWinner ? "accent" : needsPick && decision.tied.includes(id) ? "warning" : "default";
            return (
              <Radio className="w-full" key={id} value={id}>
                <Radio.Content className="flex w-full items-start gap-3 px-4 py-2.5">
                  <Radio.Control className="mt-0.5">
                    <Radio.Indicator />
                  </Radio.Control>
                  <span className="flex min-w-0 flex-1 flex-col gap-2">
                    <span className="flex items-start justify-between gap-3">
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className={`max-w-full min-w-0 break-words ${isWinner ? "font-semibold" : "font-normal"}`}>
                          {labelOf(id)}
                        </span>
                        {isPick && (
                          <Chip className="shrink-0" color="accent" size="sm" variant="soft">
                            Sua escolha
                          </Chip>
                        )}
                      </span>
                      <span className={`shrink-0 tabular-nums ${isWinner ? "font-semibold" : "text-muted font-normal"}`}>
                        {pluralize(votes, "voto", "votos")}
                      </span>
                    </span>
                    {/* Hidden from the radio's name: the count beside it already says this in words. */}
                    <span aria-hidden className="block w-full">
                      <ProgressBar
                        aria-label={labelOf(id)}
                        className={`gap-0 ${barColor === "default" ? QUIET_BAR : ""}`}
                        color={barColor}
                        maxValue={mostVotes}
                        size="sm"
                        value={votes}
                      >
                        <ProgressBar.Track>
                          <ProgressBar.Fill />
                        </ProgressBar.Track>
                      </ProgressBar>
                    </span>
                  </span>
                </Radio.Content>
              </Radio>
            );
          })}
        </RadioGroup>
        {!isReadOnly && decision.overrideId !== null && (
          <Card.Footer className="px-2 pb-2">
            <Button variant="ghost" onPress={() => onPick(null)}>
              Voltar para a apuração
            </Button>
          </Card.Footer>
        )}
      </Card>
    </section>
  );
}
