"use client";

import { ArrowDown, ArrowUp, Pencil, TrashBin } from "@gravity-ui/icons";
import { Button, Form, Input, TextField } from "@heroui/react";
import { useState, useTransition } from "react";
import {
  lastOptionError,
  MAX_OPTIONS,
  MAX_TITLE_LENGTH,
  priceRangesLookOutOfOrder,
  type OptionKind,
  type Result,
} from "@/domain/events/rules";
import { pluralize } from "@/lib/format";
import { IconAction } from "../../../_components/icon-action";
import { addOptionAction, moveOptionAction, removeOptionAction, renameOptionAction } from "../setup-actions";
import { FormMessage } from "./details-form";
import { SettingsSection } from "./settings-section";

interface Option {
  id: string;
  label: string;
  votes: number;
}

const COPY: Record<OptionKind, { newLabel: string; limit: string }> = {
  variation: { newLabel: "Nova variação", limit: "Limite de variações atingido." },
  priceRange: { newLabel: "Nova faixa de preço", limit: "Limite de faixas de preço atingido." },
};

export function OptionsEditor({
  eventId,
  kind,
  title,
  options,
  answered,
  frozen,
}: {
  eventId: string;
  kind: OptionKind;
  title: string;
  options: Option[];
  /** People whose first submission is final, so they can't tick anything added now. */
  answered: number;
  /** After the draw nothing here changes. */
  frozen: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const ordered = kind === "priceRange";
  const copy = COPY[kind];
  const atLimit = options.length >= MAX_OPTIONS[kind];
  const outOfOrder = ordered && priceRangesLookOutOfOrder(options.map((option) => option.label));

  function run(action: () => Promise<Result>, onDone?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.ok) onDone?.();
      else setError(result.error);
    });
  }

  /** Says why a remove icon is grayed out, because a disabled button can't show its own tooltip. */
  function note(): string | undefined {
    if (frozen) return "Depois do sorteio, as opções não mudam mais.";
    if (options.length === 1) return lastOptionError(kind);
    if (options.some((option) => option.votes > 0)) return "Uma opção com votos não pode ser removida.";
    return undefined;
  }

  return (
    <SettingsSection count={options.length} flush note={note()} title={title}>
      <ul aria-label={title} className="divide-separator divide-y">
        {options.map((option, index) => (
          <li className="px-4 py-2" key={option.id}>
            {editing?.id === option.id ? (
              <Form
                className="flex flex-col gap-2 py-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  run(() => renameOptionAction(eventId, kind, option.id, editing.label), () => setEditing(null));
                }}
                validationBehavior="aria"
              >
                <TextField
                  aria-label={`Novo título de ${option.label}`}
                  autoFocus
                  fullWidth
                  onChange={(label) => setEditing({ id: option.id, label })}
                  value={editing.label}
                  variant="secondary"
                >
                  <Input maxLength={MAX_TITLE_LENGTH} />
                </TextField>
                <div className="flex gap-2">
                  <Button isPending={pending} type="submit" variant="outline">
                    Salvar
                  </Button>
                  <Button onPress={() => setEditing(null)} variant="ghost">
                    Cancelar
                  </Button>
                </div>
              </Form>
            ) : (
              <div className="flex min-h-10 flex-wrap items-center justify-end gap-0.5">
                <div className="min-w-40 flex-1 py-1">
                  <p className="[overflow-wrap:anywhere]">{option.label}</p>
                  {option.votes > 0 && (
                    <p className="text-muted text-xs tabular-nums">{pluralize(option.votes, "voto", "votos")}</p>
                  )}
                </div>
                {!frozen && (
                  // One group, so on a small phone the icons wrap below the title together rather than two by two.
                  <div className="flex shrink-0 items-center gap-0.5">
                    {ordered && (
                      <>
                        <IconAction
                          isDisabled={index === 0 || pending}
                          label={`Subir ${option.label}`}
                          onPress={() => run(() => moveOptionAction(eventId, kind, option.id, "up"))}
                          tooltip="Subir"
                        >
                          <ArrowUp />
                        </IconAction>
                        <IconAction
                          isDisabled={index === options.length - 1 || pending}
                          label={`Descer ${option.label}`}
                          onPress={() => run(() => moveOptionAction(eventId, kind, option.id, "down"))}
                          tooltip="Descer"
                        >
                          <ArrowDown />
                        </IconAction>
                      </>
                    )}
                    <IconAction
                      label={`Renomear ${option.label}`}
                      onPress={() => {
                        setError(null);
                        setEditing({ id: option.id, label: option.label });
                      }}
                      tooltip="Renomear"
                    >
                      <Pencil />
                    </IconAction>
                    <IconAction
                      isDisabled={option.votes > 0 || options.length === 1 || pending}
                      label={`Remover ${option.label}`}
                      onPress={() => run(() => removeOptionAction(eventId, kind, option.id))}
                      tooltip="Remover"
                    >
                      <TrashBin />
                    </IconAction>
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>

      {!frozen && (
        <div className="border-separator flex flex-col gap-3 border-t px-4 py-3">
          {outOfOrder && (
            <FormMessage status="warning">Parece fora de ordem. Coloque a faixa mais barata primeiro.</FormMessage>
          )}
          {error && <FormMessage status="danger">{error}</FormMessage>}
          {atLimit ? (
            <p className="text-muted text-sm">{copy.limit}</p>
          ) : (
            <Form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                run(() => addOptionAction(eventId, kind, draft), () => setDraft(""));
              }}
              validationBehavior="aria"
            >
              <div className="flex items-center gap-2">
                <TextField
                  aria-label={copy.newLabel}
                  className="min-w-0 flex-1"
                  fullWidth
                  onChange={setDraft}
                  value={draft}
                  variant="secondary"
                >
                  <Input maxLength={MAX_TITLE_LENGTH} placeholder={copy.newLabel} />
                </TextField>
                {draft.trim() !== "" && (
                  <Button className="shrink-0" isPending={pending} type="submit" variant="outline">
                    Adicionar
                  </Button>
                )}
              </div>
              {answered > 0 && draft.trim() !== "" && (
                <FormMessage status="warning">
                  {answered === 1 ? "1 pessoa já respondeu e não vai" : `${answered} pessoas já responderam e não vão`}{" "}
                  poder marcar esta opção, porque a primeira resposta é final.
                </FormMessage>
              )}
            </Form>
          )}
        </div>
      )}
    </SettingsSection>
  );
}
