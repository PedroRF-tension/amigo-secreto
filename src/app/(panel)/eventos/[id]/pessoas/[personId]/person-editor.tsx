"use client";

import { AlertDialog, Button, Description, Form, Input, Label, TextField } from "@heroui/react";
import { useState, useTransition } from "react";
import { MAX_PERSON_NAME_LENGTH } from "@/domain/people/paste";
import { repairPersonAction } from "../../_actions/draw";
import { attempt } from "../../_components/attempt";
import { FormMessage } from "../../_settings/details-form";
import { correctPersonNameAction, removePersonAction } from "../../setup-actions";

export function PersonEditor({
  eventId,
  personId,
  name,
  currentName,
  removalBlockedReason,
  repairsDraw,
}: {
  eventId: string;
  personId: string;
  name: string;
  /** Empty when all we have is the phone number. */
  currentName: string;
  removalBlockedReason: string | null;
  /** After the draw, removing someone repairs the chain instead of deleting them. */
  repairsDraw: boolean;
}) {
  const [draft, setDraft] = useState(currentName);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const [removing, startRemoving] = useTransition();

  function save() {
    setSaved(false);
    setError(null);
    startSaving(async () => {
      const result = await correctPersonNameAction(eventId, personId, draft);
      if (result.ok) setSaved(true);
      else setError(result.error);
    });
  }

  function remove() {
    setRemoveError(null);
    startRemoving(async () => {
      // A success redirects to the Event, so getting here means it was refused.
      const action = repairsDraw ? repairPersonAction : removePersonAction;
      const result = await attempt(() => action(eventId, personId));
      setRemoveError(result.error ?? null);
    });
  }

  return (
    <div className="flex flex-col gap-10 pt-3">
      {/* Off the surface on purpose: fixing a name is the exception, and the Answer above is the page. */}
      <Form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        validationBehavior="aria"
      >
        <TextField
          fullWidth
          onChange={(value) => {
            setDraft(value);
            setSaved(false);
          }}
          value={draft}
        >
          <Label>Nome</Label>
          <Input maxLength={MAX_PERSON_NAME_LENGTH} />
          <Description>A correção vale mais que o nome que a pessoa respondeu.</Description>
        </TextField>
        {error && <FormMessage status="danger">{error}</FormMessage>}
        {saved && <FormMessage status="success">Salvo.</FormMessage>}
        <Button className="self-start" isPending={saving} type="submit" variant="outline">
          Salvar nome
        </Button>
      </Form>

      {removalBlockedReason ? (
        <p className="text-muted text-sm">{removalBlockedReason}</p>
      ) : (
        <AlertDialog>
          <Button className="self-start" variant="danger-soft">
            {repairsDraw ? "Tirar do sorteio" : "Remover do evento"}
          </Button>
          <AlertDialog.Backdrop>
            <AlertDialog.Container>
              <AlertDialog.Dialog className="sm:max-w-[400px]">
                <AlertDialog.Header>
                  <AlertDialog.Icon status="danger" />
                  <AlertDialog.Heading>{repairsDraw ? "Tirar do sorteio?" : "Remover esta pessoa?"}</AlertDialog.Heading>
                </AlertDialog.Header>
                <AlertDialog.Body className="flex flex-col gap-3">
                  {repairsDraw ? (
                    <p>
                      <strong className="break-words">{name}</strong> sai do sorteio, e não dá para desfazer. Só quem
                      tirou essa pessoa recebe uma mensagem com um novo nome, e o painel não mostra quem é.
                    </p>
                  ) : (
                    <p>
                      <strong className="break-words">{name}</strong> sai do evento. Se já recebeu o convite, o botão
                      dela deixa de valer.
                    </p>
                  )}
                  {removeError && <FormMessage status="danger">{removeError}</FormMessage>}
                </AlertDialog.Body>
                <AlertDialog.Footer>
                  <Button isDisabled={removing} slot="close" variant="tertiary">
                    Cancelar
                  </Button>
                  <Button isPending={removing} onPress={remove} variant="danger">
                    {repairsDraw ? "Tirar" : "Remover"}
                  </Button>
                </AlertDialog.Footer>
              </AlertDialog.Dialog>
            </AlertDialog.Container>
          </AlertDialog.Backdrop>
        </AlertDialog>
      )}
    </div>
  );
}
