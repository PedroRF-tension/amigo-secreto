"use client";

import { ArrowRotateRight } from "@gravity-ui/icons";
import { AlertDialog, Button, Tooltip, useOverlayState } from "@heroui/react";
import { useState, useTransition } from "react";
import { attempt } from "./attempt";

interface ConfirmSendButtonProps {
  action: () => Promise<{ error?: string }>;
  body: string;
  className?: string;
  confirmLabel: string;
  heading: string;
  /** A quiet round button with the resend arrow, for rows where the label would repeat all the way down. */
  iconOnly?: boolean;
  isDisabled?: boolean;
  label: string;
  variant?: "primary" | "outline" | "ghost";
}

/** Every use messages real people and costs money, so a stray tap on a phone only opens this. */
export function ConfirmSendButton({
  action,
  body,
  className,
  confirmLabel,
  heading,
  iconOnly = false,
  isDisabled,
  label,
  variant = "primary",
}: ConfirmSendButtonProps) {
  const dialog = useOverlayState();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const confirm = () => {
    setError(null);
    startTransition(async () => {
      const result = await attempt(action);
      // A failure stays on screen in the dialog, next to the button that tries again.
      if (result.error) setError(result.error);
      else dialog.close();
    });
  };

  return (
    <>
      {iconOnly ? (
        <Tooltip>
          <Button aria-label={label} className="text-muted" isDisabled={isDisabled} isIconOnly onPress={dialog.open} variant={variant}>
            <ArrowRotateRight />
          </Button>
          <Tooltip.Content>{label}</Tooltip.Content>
        </Tooltip>
      ) : (
        <Button className={className} isDisabled={isDisabled} onPress={dialog.open} variant={variant}>
          {label}
        </Button>
      )}
      <AlertDialog.Backdrop isOpen={dialog.isOpen} onOpenChange={dialog.setOpen}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[400px]">
            <AlertDialog.Header>
              <AlertDialog.Heading>{heading}</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="flex flex-col gap-2">
              <p>{body}</p>
              {error && (
                <p className="text-danger text-sm" role="alert">
                  {error}
                </p>
              )}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button isPending={isPending} onPress={confirm}>
                {confirmLabel}
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </>
  );
}
