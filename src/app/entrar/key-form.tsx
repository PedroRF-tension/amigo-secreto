"use client";

import { Button, FieldError, Form, Input, Label, TextField } from "@heroui/react";
import { useActionState } from "react";
import { unlock, type UnlockState } from "./actions";

const initial: UnlockState = {};

export function KeyForm() {
  const [state, action, pending] = useActionState(unlock, initial);

  return (
    <Form action={action} className="flex w-full flex-col gap-4">
      {/* "aria": with native validation, the server's error would block the browser from resubmitting. */}
      <TextField
        fullWidth
        isRequired
        isInvalid={Boolean(state.error)}
        name="key"
        type="password"
        validationBehavior="aria"
      >
        <Label>Chave de acesso</Label>
        <Input autoComplete="current-password" />
        <FieldError>{state.error}</FieldError>
      </TextField>
      <Button fullWidth isPending={pending} type="submit">
        Entrar
      </Button>
    </Form>
  );
}
