"use client";

import { Alert, Description, FieldError, Form, Input, Label, TextField } from "@heroui/react";
import { useState, useTransition } from "react";
import { cleanText, eventNameError, MAX_NAME_LENGTH, organizerNameError } from "@/domain/events/rules";
import { updateDetailsAction } from "../setup-actions";
import { ReadOnlyFacts, SaveRow, SettingsSection } from "./settings-section";

export function DetailsForm({
  eventId,
  name: savedName,
  organizerName: savedOrganizerName,
  locked,
}: {
  eventId: string;
  name: string;
  organizerName: string;
  /** Invites already carry these names, so they stop changing once invites go out. */
  locked: boolean;
}) {
  const [name, setName] = useState(savedName);
  const [organizerName, setOrganizerName] = useState(savedOrganizerName);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const nameError = eventNameError(name);
  const organizerError = organizerNameError(organizerName);
  // The command cleans what it stores, so spaces it would drop aren't something to save.
  const dirty = cleanText(name) !== savedName || cleanText(organizerName) !== savedOrganizerName;

  if (locked) {
    return (
      <SettingsSection note="Os convites já levam esses nomes, então não mudam mais." title="Detalhes">
        <ReadOnlyFacts
          facts={[
            { label: "Nome", value: savedName },
            { label: "Organização", value: savedOrganizerName },
          ]}
        />
      </SettingsSection>
    );
  }

  function submit() {
    setSaved(false);
    setError(null);
    if (nameError || organizerError) {
      setShowErrors(true);
      return;
    }
    setShowErrors(false);
    startTransition(async () => {
      const result = await updateDetailsAction(eventId, { name, organizerName });
      if (result.ok) setSaved(true);
      else setError(result.error);
    });
  }

  return (
    <SettingsSection title="Detalhes">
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
          isInvalid={showErrors && Boolean(nameError)}
          isRequired
          onChange={(value) => {
            setName(value);
            setSaved(false);
          }}
          value={name}
          variant="secondary"
        >
          <Label>Nome do evento</Label>
          <Input maxLength={MAX_NAME_LENGTH} />
          <FieldError>{nameError}</FieldError>
        </TextField>
        <TextField
          fullWidth
          isInvalid={showErrors && Boolean(organizerError)}
          isRequired
          onChange={(value) => {
            setOrganizerName(value);
            setSaved(false);
          }}
          value={organizerName}
          variant="secondary"
        >
          <Label>Organização</Label>
          <Input maxLength={MAX_NAME_LENGTH} />
          <Description>Aparece no convite que cada pessoa recebe.</Description>
          <FieldError>{organizerError}</FieldError>
        </TextField>
        {error && <FormMessage status="danger">{error}</FormMessage>}
        <SaveRow dirty={dirty} pending={pending} saved={saved} />
      </Form>
    </SettingsSection>
  );
}

export function FormMessage({
  status,
  children,
}: {
  status: "danger" | "success" | "warning";
  children: React.ReactNode;
}) {
  return (
    <Alert className="bg-surface-secondary shadow-none" status={status}>
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{children}</Alert.Description>
      </Alert.Content>
    </Alert>
  );
}
