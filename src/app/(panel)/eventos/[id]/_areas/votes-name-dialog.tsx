"use client";

import { Button, FieldError, Input, Label, Modal, TextField } from "@heroui/react";
import { useState } from "react";
import { MAX_PERSON_NAME_LENGTH } from "@/domain/people/paste";

export interface PersonName {
  /** What the admin knows them as: their name, or else the formatted phone. */
  name: string;
  /** They have no name of their own or confirmed by the admin, so including them asks for one. */
  needsName: boolean;
  /** Only sent when `needsName`, to pre-fill the dialog. */
  panelName: string | null;
  /** An old row saying they didn't want in. Nobody can say that any more, so they aren't waited on either. */
  notParticipating: boolean;
}

/** Whoever draws a forced-in person receives this name, so it can't be a phone number or an unchecked nickname. */
export function NameDialog({
  person,
  error,
  isPending,
  onCancel,
  onSubmit,
}: {
  person: PersonName;
  error: string | undefined;
  isPending: boolean;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const prefill = person.panelName ?? "";
  // Follows the page until the admin types, because stale page data can open this just before the fresh data lands.
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? prefill;

  return (
    <Modal.Backdrop isOpen onOpenChange={(isOpen) => !isOpen && onCancel()}>
      <Modal.Container placement="auto">
        <Modal.Dialog className="sm:max-w-md">
          <Modal.Header>
            <Modal.Heading>{prefill ? "Confirme o nome" : "Qual é o nome?"}</Modal.Heading>
            <p className="text-muted mt-1.5 text-sm break-words">
              {prefill
                ? `Quem tirar ${person.name} recebe o nome abaixo no WhatsApp. Confira se está certo.`
                : `${person.name} ainda não tem nome aqui, e quem tirar essa pessoa precisa saber quem é.`}
            </p>
          </Modal.Header>
          <Modal.Body className="p-1">
            <TextField
              // There's nothing to type when confirming, and a phone keyboard would cover the name.
              autoFocus={!prefill}
              fullWidth
              isInvalid={Boolean(error)}
              maxLength={MAX_PERSON_NAME_LENGTH}
              validationBehavior="aria"
              value={name}
              variant="secondary"
              onChange={setTyped}
            >
              <Label>Nome</Label>
              <Input />
              <FieldError>{error}</FieldError>
            </TextField>
          </Modal.Body>
          <Modal.Footer>
            <Button slot="close" variant="tertiary">
              Cancelar
            </Button>
            <Button isDisabled={!name.trim()} isPending={isPending} onPress={() => onSubmit(name)}>
              Incluir
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
