"use client";

import { Description, FieldError, Form, Input, Label, TextField } from "@heroui/react";
import { useState, useTransition } from "react";
import { updateScheduleAction } from "../setup-actions";
import { AutoDrawSwitch } from "./auto-draw-switch";
import { SaveRow, SettingsSection } from "./settings-section";

export function ScheduleForm({
  eventId,
  deadline: savedDeadline,
  autoDraw: savedAutoDraw,
  invited,
  closed,
}: {
  eventId: string;
  /** Already in the input's format, in São Paulo time. Empty when there's no deadline. */
  deadline: string;
  autoDraw: boolean;
  invited: boolean;
  /** The sweep only looks at a deadline while the form is open, so a closed form says what this one means. */
  closed: boolean;
}) {
  const [deadline, setDeadline] = useState(savedDeadline);
  const [autoDraw, setAutoDraw] = useState(savedAutoDraw);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  // After invites auto-draw only changes by clearing the deadline, so what's saved is what counts:
  // local state would still say "on" after that, and the next save would be refused for changing it.
  const currentAutoDraw = invited ? savedAutoDraw : autoDraw;
  const autoDrawLocked = invited || !deadline;
  const showsAutoDraw = Boolean(deadline) && currentAutoDraw;
  const dirty = deadline !== savedDeadline || currentAutoDraw !== savedAutoDraw;

  function changeDeadline(value: string) {
    setDeadline(value);
    setSaved(false);
    setError(null);
    if (!value && !invited) setAutoDraw(false);
  }

  function submit() {
    setSaved(false);
    setError(null);
    startTransition(async () => {
      const result = await updateScheduleAction(eventId, { deadline, autoDraw: currentAutoDraw });
      if (result.ok) setSaved(true);
      else setError(result.error);
    });
  }

  function autoDrawHint(): string {
    if (invited && !deadline && savedAutoDraw) return "Sem prazo, o sorteio automático é desligado ao salvar.";
    if (invited) return "Depois do envio do formulário, isso não muda.";
    return deadline ? "O sorteio roda sozinho quando o prazo acabar." : "Defina um prazo para poder ligar.";
  }

  return (
    <SettingsSection note={closed ? "O formulário está fechado: este prazo só vale se você reabrir." : undefined} title="Prazo">
      <Form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        validationBehavior="aria"
      >
        <TextField
          fullWidth
          isInvalid={Boolean(error)}
          onChange={changeDeadline}
          type="datetime-local"
          value={deadline}
          variant="secondary"
        >
          <Label>Prazo para responder</Label>
          <Input />
          <Description>Horário de Brasília. Deixe em branco para ficar sem prazo.</Description>
          <FieldError>{error}</FieldError>
        </TextField>
        <AutoDrawSwitch
          hint={autoDrawHint()}
          isDisabled={autoDrawLocked}
          isSelected={showsAutoDraw}
          onChange={(value) => {
            setAutoDraw(value);
            setSaved(false);
          }}
        />
        <SaveRow dirty={dirty} label="Salvar prazo" pending={pending} saved={saved} />
      </Form>
    </SettingsSection>
  );
}
