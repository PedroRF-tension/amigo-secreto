"use client";

import { Button, Label, ListBox, Select, type Key } from "@heroui/react";
import { useState, useTransition } from "react";
import { pluralize } from "@/lib/format";
import { announceStarterAction, chooseStarterAction, drawStarterAction, resendFailedStartersAction } from "../_actions/draw";
import { attempt } from "../_components/attempt";
import { ConfirmSendButton } from "../_components/confirm-send-button";

export interface StarterView {
  id: string;
  name: string;
  /** Already formatted, so server and phone show the same time. */
  announcedAt: string | null;
  audience: number;
  total: number;
  failed: number;
}

/**
 * "Quem começa": drawn at random from the chain or picked by the admin, shown only to them until they
 * announce it, so a choice they don't like can be redone before anyone hears.
 */
export function StarterBlock({
  eventId,
  starter,
  candidates,
  canSend,
}: {
  eventId: string;
  starter: StarterView | null;
  candidates: { id: string; name: string }[];
  canSend: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const drawAgain = () => {
    setError(null);
    startTransition(async () => {
      const result = await attempt(() => drawStarterAction(eventId));
      if (result.error) setError(result.error);
    });
  };

  const choose = (personId: Key | null) => {
    if (typeof personId !== "string" || personId === starter?.id) return;
    setError(null);
    startTransition(async () => {
      const result = await attempt(() => chooseStarterAction(eventId, personId));
      if (result.error) setError(result.error);
    });
  };

  return (
    <section aria-label="Quem começa" className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <h3 className="text-sm font-semibold">Quem começa</h3>
        {starter ? (
          <p className="font-display text-lg leading-snug font-semibold break-words">{starter.name}</p>
        ) : (
          <p className="text-muted text-sm">Sorteie ou escolha quem abre a revelação na troca de presentes.</p>
        )}
        {starter?.announcedAt && (
          <p className="text-muted text-sm tabular-nums">
            Avisado em {starter.announcedAt}: {pluralize(starter.total, "mensagem", "mensagens")}
            {starter.failed > 0 && <span className="text-danger">, {starter.failed === 1 ? "1 falhou" : `${starter.failed} falharam`}</span>}
          </p>
        )}
      </div>
      {error && (
        <p className="text-danger text-sm" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2">
        {starter && !starter.announcedAt && (
          <ConfirmSendButton
            action={announceStarterAction.bind(null, eventId)}
            body={`${pluralize(starter.audience, "pessoa recebe", "pessoas recebem")} no WhatsApp que ${starter.name} começa a revelação.`}
            className="w-full"
            confirmLabel="Avisar"
            heading="Avisar todo mundo?"
            isDisabled={!canSend}
            label="Avisar todos"
          />
        )}
        {starter?.announcedAt && starter.failed > 0 && (
          <ConfirmSendButton
            action={resendFailedStartersAction.bind(null, eventId)}
            body="Quem não recebeu o aviso de quem começa recebe de novo no WhatsApp."
            className="w-full"
            confirmLabel="Reenviar"
            heading="Reenviar falhas?"
            isDisabled={!canSend}
            label="Reenviar falhas"
            variant="outline"
          />
        )}
        <Button className="w-full" isPending={pending} onPress={drawAgain} variant={starter ? "outline" : "primary"}>
          {starter ? "Sortear de novo" : "Sortear quem começa"}
        </Button>
        {candidates.length > 0 && (
          <Select
            fullWidth
            isDisabled={pending}
            onChange={choose}
            placeholder="Escolher pessoa"
            value={starter?.id ?? null}
            variant="secondary"
          >
            <Label>Ou escolha quem começa</Label>
            <Select.Trigger>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {candidates.map((person) => (
                  <ListBox.Item id={person.id} key={person.id} textValue={person.name}>
                    {person.name}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        )}
      </div>
    </section>
  );
}
