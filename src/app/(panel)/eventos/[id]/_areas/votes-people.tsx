"use client";

import { Check, CircleDashed, Ellipsis, Hourglass, Minus, PersonXmark, Plus, Xmark } from "@gravity-ui/icons";
import { Button, Card, Dropdown, Label, Tooltip } from "@heroui/react";
import { useState } from "react";
import type { PersonOutcome, PersonReason, TallyPerson } from "@/domain/tally";
import { SectionHeader } from "../../../_components/section-header";
import { TONE_CLASS, type Tone } from "../../../_components/status-display";
import type { PersonName } from "./votes-name-dialog";

type Override = TallyPerson["override"];

type GroupId = "in" | "awaiting" | "unanswered" | "out";

const GROUP_TITLES: Record<GroupId, string> = {
  in: "Participam",
  awaiting: "A definir",
  unanswered: "Sem resposta",
  out: "Fora",
};

const GROUP_ORDER: GroupId[] = ["in", "awaiting", "unanswered", "out"];

/** What a row says. The Tally counts an old "not participating" row as no answer, but nobody's waiting on them. */
type ShownReason = PersonReason | "not_participating";

function shownReason(outcome: PersonOutcome, names: Record<string, PersonName>): ShownReason {
  return outcome.reason === "no_answer" && names[outcome.id]?.notParticipating ? "not_participating" : outcome.reason;
}

function groupOf(outcome: PersonOutcome, reason: ShownReason, isFormOpen: boolean): GroupId {
  if (outcome.eligible) return "in";
  if (reason === "awaiting_winner") return "awaiting";
  // They can still answer, so they aren't out yet.
  if (reason === "no_answer" && isFormOpen) return "unanswered";
  return "out";
}

function reasonText(reason: ShownReason, winnerLabel: string | undefined, isFormOpen: boolean): string {
  switch (reason) {
    case "ticked":
      return `Marcou ${winnerLabel}`;
    case "forced":
      return "Inclusão manual";
    case "awaiting_winner":
      return "Falta definir a variação";
    case "no_tick":
      return `Não marcou ${winnerLabel}`;
    case "not_participating":
      return "Não participa";
    case "no_answer":
      return isFormOpen ? "Ainda pode responder" : "Sem resposta";
    case "excluded":
      return "Exclusão manual";
    case "removed":
      return "Saiu depois do sorteio";
  }
}

/** Accent marks what the admin decided by hand, so their own calls are easy to find in a list. */
const OUTCOME_MARKS: Record<ShownReason, { icon: React.ComponentType<{ className?: string }>; tone: Tone }> = {
  ticked: { icon: Check, tone: "success" },
  forced: { icon: Plus, tone: "accent" },
  awaiting_winner: { icon: Hourglass, tone: "neutral" },
  no_answer: { icon: CircleDashed, tone: "neutral" },
  no_tick: { icon: Minus, tone: "neutral" },
  not_participating: { icon: Minus, tone: "neutral" },
  excluded: { icon: Xmark, tone: "accent" },
  removed: { icon: PersonXmark, tone: "neutral" },
};

/** `StatusGlyph`'s sibling for Tally outcomes: same circle and tones. Decorative, since the reason says it in words. */
function OutcomeGlyph({ reason }: { reason: ShownReason }) {
  const { icon: Icon, tone } = OUTCOME_MARKS[reason];
  return (
    <span aria-hidden className={`status-glyph flex size-9 shrink-0 items-center justify-center rounded-full ${TONE_CLASS[tone]}`}>
      <Icon className="size-4" />
    </span>
  );
}

function DecisionMenu({
  name,
  override,
  autoFocus,
  onChange,
}: {
  name: string;
  override: Override;
  autoFocus: boolean;
  onChange: (override: Override) => void;
}) {
  const label = `Decisão sobre ${name}`;
  return (
    <Dropdown>
      <Tooltip>
        <Button aria-label={label} autoFocus={autoFocus} className="text-muted" isIconOnly variant="ghost">
          <Ellipsis />
        </Button>
        <Tooltip.Content className="max-w-64 break-words">{label}</Tooltip.Content>
      </Tooltip>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={label}
          // What's already decided has nothing to do, and the row's reason says which one it is.
          disabledKeys={override ? [override] : []}
          onAction={(key) => onChange(key === "include" || key === "exclude" ? key : null)}
        >
          <Dropdown.Item id="include" textValue="Incluir">
            <Label>Incluir</Label>
          </Dropdown.Item>
          <Dropdown.Item id="exclude" textValue="Excluir">
            <Label>Excluir</Label>
          </Dropdown.Item>
          {override && (
            <Dropdown.Item id="follow" textValue="Seguir a apuração">
              <Label>Seguir a apuração</Label>
            </Dropdown.Item>
          )}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** Who's in or out, grouped so the group says the status and each row only has to say why. */
export function PeopleReview({
  outcomes,
  names,
  overrides,
  winnerLabel,
  isReadOnly,
  isFormOpen,
  onChange,
}: {
  outcomes: PersonOutcome[];
  names: Record<string, PersonName>;
  overrides: Map<string, Override>;
  winnerLabel: string | undefined;
  isReadOnly: boolean;
  isFormOpen: boolean;
  onChange: (personId: string, override: Override) => void;
}) {
  // A decision can move the row to another group, which remounts its button, so focus has to go with it.
  const [decidedId, setDecidedId] = useState<string | null>(null);
  const membersOf = (group: GroupId) =>
    outcomes.filter((outcome) => groupOf(outcome, shownReason(outcome, names), isFormOpen) === group);
  const inCount = membersOf("in").length;
  const awaitingCount = membersOf("awaiting").length;
  const unansweredCount = membersOf("unanswered").length;
  const outCount = membersOf("out").length;

  return (
    <section aria-label="Pessoas" className="flex flex-col gap-3">
      <SectionHeader
        description={
          <span className="tabular-nums">
            {inCount} {inCount === 1 ? "participa" : "participam"}
            {awaitingCount > 0 && ` · ${awaitingCount} a definir`}
            {unansweredCount > 0 && ` · ${unansweredCount} sem resposta`}
            {(outCount > 0 || !isFormOpen) && ` · ${outCount} fora`}
          </span>
        }
        title="Pessoas"
      />
      {GROUP_ORDER.map((group) => {
        const members = membersOf(group);
        if (members.length === 0) return null;
        return (
          <section aria-label={GROUP_TITLES[group]} className="flex flex-col gap-2" key={group}>
            <h3 className="text-muted px-1 text-xs font-medium">
              {GROUP_TITLES[group]}
              <span className="ml-1 tabular-nums">{members.length}</span>
            </h3>
            <Card className="p-0">
              <ul className="divide-separator divide-y">
                {members.map((outcome) => {
                  const name = names[outcome.id]?.name ?? "";
                  return (
                    <li className="flex items-center gap-3 px-4 py-1" key={outcome.id}>
                      <OutcomeGlyph reason={shownReason(outcome, names)} />
                      <div className="flex min-h-14 min-w-0 flex-1 flex-col justify-center py-2">
                        <span className="text-sm font-medium break-words">{name}</span>
                        <span className="text-muted text-sm break-words">
                          {reasonText(shownReason(outcome, names), winnerLabel, isFormOpen)}
                        </span>
                      </div>
                      {!isReadOnly && (
                        <DecisionMenu
                          autoFocus={decidedId === outcome.id}
                          name={name}
                          override={overrides.get(outcome.id) ?? null}
                          onChange={(override) => {
                            setDecidedId(outcome.id);
                            onChange(outcome.id, override);
                          }}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          </section>
        );
      })}
    </section>
  );
}
