"use client";

import { AlertDialog, Button } from "@heroui/react";
import { useState, useTransition } from "react";
import { closeForm } from "../_actions/close";
import { attempt } from "./attempt";

/** Closes the form by hand, which always goes to review: only the deadline path auto-draws. */
export function CloseAction({ eventId, variant = "primary" }: { eventId: string; variant?: "primary" | "outline" }) {
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function close() {
    startTransition(async () => {
      // On success the stage changes and this action is replaced, dialog included.
      setError((await attempt(() => closeForm(eventId))).error);
    });
  }

  return (
    <AlertDialog>
      <Button className="w-full" variant={variant}>
        Fechar formulário
      </Button>
      <AlertDialog.Backdrop>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[400px]">
            <AlertDialog.Header>
              <AlertDialog.Icon status="warning" />
              <AlertDialog.Heading>Fechar o formulário?</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body>
              <p>Ninguém mais consegue responder, e você revisa a apuração antes do sorteio. Dá para reabrir depois.</p>
              {error && <p className="text-danger mt-2 text-sm">{error}</p>}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button isPending={pending} onPress={close}>
                Fechar
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog>
  );
}
