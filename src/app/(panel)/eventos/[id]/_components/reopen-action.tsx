"use client";

import { Button, Description, FieldError, Input, Label, Modal, TextField, useOverlayState } from "@heroui/react";
import { useState, useTransition } from "react";
import { formatDeadline } from "@/lib/format";
import { reopenForm } from "../_actions/close";
import { attempt } from "./attempt";

/** The value a datetime-local input expects: the phone's own local time, without a zone. */
function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Reopening needs a future or empty deadline, so the sweep doesn't close it again on the next tick. */
export function ReopenAction({
  eventId,
  deadlineAt,
  autoDraw,
}: {
  eventId: string;
  deadlineAt: Date | null;
  autoDraw: boolean;
}) {
  const dialog = useOverlayState();
  const [deadline, setDeadline] = useState("");
  const [deadlineIsOver, setDeadlineIsOver] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function open() {
    const isOver = deadlineAt !== null && deadlineAt.getTime() <= Date.now();
    setDeadlineIsOver(isOver);
    setDeadline(deadlineAt && !isOver ? toLocalInput(deadlineAt) : "");
    setError(undefined);
    dialog.open();
  }

  function reopen() {
    startTransition(async () => {
      // On success the stage changes and this action is replaced, dialog included.
      const deadlineAt = deadline ? new Date(deadline).toISOString() : null;
      setError((await attempt(() => reopenForm(eventId, deadlineAt))).error);
    });
  }

  return (
    <>
      <Button className="w-full" variant="outline" onPress={open}>
        Reabrir formulário
      </Button>
      <Modal.Backdrop isOpen={dialog.isOpen} onOpenChange={dialog.setOpen}>
        <Modal.Container placement="auto">
          <Modal.Dialog className="sm:max-w-md">
            <Modal.Header>
              <Modal.Heading>Reabrir o formulário?</Modal.Heading>
              <p className="text-muted mt-1.5 text-sm">
                Os botões antigos voltam a funcionar, e suas escolhas na apuração continuam valendo.
              </p>
            </Modal.Header>
            <Modal.Body className="p-1">
              <TextField
                fullWidth
                isInvalid={Boolean(error)}
                type="datetime-local"
                validationBehavior="aria"
                value={deadline}
                variant="secondary"
                onChange={setDeadline}
              >
                <Label>Novo prazo</Label>
                <Input />
                <Description>
                  {deadlineIsOver && deadlineAt ? `O prazo de ${formatDeadline(deadlineAt)} já passou. ` : ""}
                  {autoDraw && !deadline
                    ? "Em branco, fica sem prazo e sem sorteio automático."
                    : "Em branco, fica sem prazo."}
                </Description>
                <FieldError>{error}</FieldError>
              </TextField>
            </Modal.Body>
            <Modal.Footer>
              <Button slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button isPending={pending} onPress={reopen}>
                Reabrir
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}
