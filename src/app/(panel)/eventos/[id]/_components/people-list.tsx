"use client";

import { ChevronRight, Person, Xmark } from "@gravity-ui/icons";
import { Button, Chip, Separator, Tooltip } from "@heroui/react";
import { ActionBar, ListView } from "@heroui-pro/react";
import { useState, useTransition } from "react";
import type { Selection } from "react-aria-components/GridList";
import type { InviteStep } from "@/domain/delivery/funnel";
import type { PersonWithStatus } from "@/domain/delivery/queries";
import type { Stage } from "@/domain/stage";
import { pluralize } from "@/lib/format";
import { StatusGlyph, StatusText } from "../../../_components/status-display";
import { resendInvitesAction } from "../invite-actions";

interface PeopleListProps {
  addAction: React.ReactNode;
  eventId: string;
  people: PersonWithStatus[];
  stage: Stage;
}

type GroupId = "failed" | "waiting" | "answered" | "out";

const GROUP_OF: Record<InviteStep, GroupId> = {
  failed: "failed",
  not_sent: "waiting",
  queued: "waiting",
  sent: "waiting",
  delivered: "waiting",
  read: "waiting",
  opened: "waiting",
  answered: "answered",
  out: "out",
};

const GROUP_ORDER: GroupId[] = ["failed", "waiting", "answered", "out"];

function groupTitle(group: GroupId, stage: Stage): string {
  switch (group) {
    case "failed":
      return "Convite falhou";
    case "waiting":
      return stage === "collecting" ? "Sem resposta" : "Não responderam";
    case "answered":
      return "Responderam";
    case "out":
      return "Fora";
  }
}

/** Grouped by what the admin would do about them, so a phone screen answers "who's missing?" on its own. */
export function PeopleList({ addAction, eventId, people, stage }: PeopleListProps) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const resendable = people.filter((person) => person.canResend);
  // A poll can change who's resendable while they stay selected, so the selection is read through this.
  const chosen = resendable.filter((person) => selected.has(person.id));
  const isSelecting = selecting && resendable.length > 0;

  function stopSelecting() {
    setSelecting(false);
    setSelected(new Set());
  }

  function select(group: PersonWithStatus[], keys: Selection) {
    const next = new Set(selected);
    for (const person of group) {
      if (keys === "all" ? person.canResend : keys.has(person.id)) next.add(person.id);
      else next.delete(person.id);
    }
    setSelected(next);
  }

  function resend() {
    setError(null);
    startTransition(async () => {
      const result = await resendInvitesAction(eventId, chosen.map((person) => person.id));
      if (result.error) setError(result.error);
      stopSelecting();
    });
  }

  const groups = GROUP_ORDER.flatMap((id) => {
    const members = people.filter((person) => GROUP_OF[person.step] === id);
    return members.length > 0 ? [{ id, members }] : [];
  });

  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-h-10 items-center justify-between gap-3">
        <p className="text-muted text-sm tabular-nums">
          {pluralize(people.length, "pessoa", "pessoas")}
          {stage === "draft" && ", convite ainda não enviado"}
        </p>
        <div className="flex shrink-0 items-center gap-1">
          {resendable.length > 0 && (
            <Button onPress={isSelecting ? stopSelecting : () => setSelecting(true)} variant="ghost">
              {isSelecting ? "Cancelar" : "Selecionar"}
            </Button>
          )}
          {addAction}
        </div>
      </div>

      {error && (
        <p className="text-danger text-sm" role="alert">
          {error}
        </p>
      )}

      {groups.map(({ id, members }) => {
        const selectable = isSelecting && members.some((person) => person.canResend);
        return (
          <section aria-label={groupTitle(id, stage)} className="flex flex-col gap-2" key={id}>
            {stage !== "draft" && (
              <h3 className="text-muted px-1 text-xs font-medium">
                {groupTitle(id, stage)}
                <span className="ml-1 tabular-nums">{members.length}</span>
              </h3>
            )}
            <ListView
              aria-label={groupTitle(id, stage)}
              // The list caches each row by its person, so what the rows read from out here has to be named.
              dependencies={[isSelecting, stage]}
              disabledBehavior="selection"
              disabledKeys={selectable ? members.filter((person) => !person.canResend).map((person) => person.id) : []}
              items={members}
              onSelectionChange={(keys) => select(members, keys)}
              selectedKeys={selected}
              selectionMode={selectable ? "multiple" : "none"}
            >
              {(person) => (
                <ListView.Item
                  href={isSelecting ? undefined : `/eventos/${eventId}/pessoas/${person.id}`}
                  id={person.id}
                  textValue={person.name}
                >
                  <ListView.ItemContent className="gap-3">
                    {stage === "draft" ? (
                      <span aria-hidden className="bg-default text-muted flex size-9 shrink-0 items-center justify-center rounded-full">
                        <Person className="size-4" />
                      </span>
                    ) : (
                      <StatusGlyph status={person.status} />
                    )}
                    <div className="flex min-w-0 flex-col">
                      <ListView.Title className="break-words whitespace-normal">{person.name}</ListView.Title>
                      {stage === "draft" ? (
                        person.phone && <span className="text-muted text-sm tabular-nums">{person.phone}</span>
                      ) : (
                        <StatusText status={person.status} />
                      )}
                    </div>
                  </ListView.ItemContent>
                  {!isSelecting && (
                    <ListView.ItemAction>
                      <ChevronRight className="text-muted size-4" />
                    </ListView.ItemAction>
                  )}
                </ListView.Item>
              )}
            </ListView>
          </section>
        );
      })}

      <ActionBar aria-label="Ações para as pessoas escolhidas" isOpen={chosen.length > 0}>
        <ActionBar.Prefix>
          <Chip className="shrink-0 tabular-nums" size="sm">
            {chosen.length}
          </Chip>
        </ActionBar.Prefix>
        <Separator />
        <ActionBar.Content>
          <Button isPending={isPending} onPress={resend} variant="ghost">
            Reenviar convite
          </Button>
        </ActionBar.Content>
        <Separator />
        <ActionBar.Suffix>
          <Tooltip>
            <Button aria-label="Limpar seleção" isIconOnly onPress={() => setSelected(new Set())} variant="ghost">
              <Xmark />
            </Button>
            <Tooltip.Content>Limpar seleção</Tooltip.Content>
          </Tooltip>
        </ActionBar.Suffix>
      </ActionBar>
    </div>
  );
}
