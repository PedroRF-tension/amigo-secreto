"use client";

import { AlertDialog, Button } from "@heroui/react";
import { useState, useTransition } from "react";
import { deleteEventAction } from "../setup-actions";
import { FormMessage } from "./details-form";

export function DeleteEventButton({ eventId, name }: { eventId: string; name: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm() {
    setError(null);
    startTransition(async () => {
      // A success redirects to the Event list, so getting here means it was refused.
      const result = await deleteEventAction(eventId);
      setError(result.error);
    });
  }

  return (
    <AlertDialog>
      <Button className="self-start" variant="danger-soft">
        Excluir evento
      </Button>
      <AlertDialog.Backdrop>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[400px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="danger" />
              <AlertDialog.Heading>Excluir este evento?</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="flex flex-col gap-3">
              <p>
                Isso apaga para sempre <strong className="break-words">{name}</strong>, com as pessoas, as respostas e
                o sorteio. Não dá para desfazer.
              </p>
              {error && <FormMessage status="danger">{error}</FormMessage>}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button isDisabled={pending} slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button isPending={pending} onPress={confirm} variant="danger">
                Excluir
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}
