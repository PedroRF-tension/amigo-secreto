"use client";

import { AlertDialog, Button, Card, Checkbox, Description, Input, Label, TextArea, TextField, useOverlayState } from "@heroui/react";
import { useState, useTransition } from "react";
import { extraLatecomers } from "@/domain/draw/counts";
import { pluralize } from "@/lib/format";
import { adjustDrawAction } from "../_actions/draw";
import { attempt } from "../_components/attempt";
import { FormMessage } from "../_settings/details-form";

interface Person {
  id: string;
  name: string;
  /** No name fit for a Result: whoever draws them needs one, so the admin types it. */
  needsName: boolean;
}

const toggled = (set: Set<string>, id: string, on: boolean) => {
  const next = new Set(set);
  if (on) next.add(id);
  else next.delete(id);
  return next;
};

function PersonCheckbox({
  person,
  isSelected,
  onChange,
  children,
}: {
  person: Person;
  isSelected: boolean;
  onChange: (on: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <li className="flex flex-col gap-2 px-4 py-1">
      <Checkbox isSelected={isSelected} onChange={onChange} variant="secondary">
        <Checkbox.Content className="min-h-12 text-sm font-medium break-words">
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          {person.name}
        </Checkbox.Content>
      </Checkbox>
      {children}
    </li>
  );
}

function Group({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <div className="flex flex-col gap-0.5 px-1">
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="text-muted text-sm">{hint}</p>
      </div>
      {children}
    </section>
  );
}

/** Counts lines with something on them. The server reads them properly and refuses what it can't. */
const pastedLines = (text: string) => text.split(/\r?\n/u).filter((line) => line.trim()).length;

export function AdjustForm({ eventId, inChain, outside }: { eventId: string; inChain: Person[]; outside: Person[] }) {
  const [absent, setAbsent] = useState<Set<string>>(new Set());
  const [joining, setJoining] = useState<Set<string>>(new Set());
  const [volunteers, setVolunteers] = useState<Set<string>>(new Set());
  const [names, setNames] = useState<Record<string, string>>({});
  const [newPeople, setNewPeople] = useState("");
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const dialog = useOverlayState();

  const leaving = absent.size;
  const arriving = joining.size + pastedLines(newPeople);
  const staying = inChain.length - leaving;
  // Counts only, so asking for volunteers can't tell whether two absent people drew each other (docs/adr/0006).
  const extras = extraLatecomers(leaving, arriving, staying);
  const present = inChain.filter((person) => !absent.has(person.id));
  const chosenVolunteers = extras > 0 ? present.filter((person) => volunteers.has(person.id)).map((person) => person.id) : [];
  const updates = staying === 0 ? 0 : leaving + Math.min(extras, chosenVolunteers.length);
  const nothing = leaving === 0 && arriving === 0;
  const tooFew = staying + arriving < 2;
  const needsVolunteer = extras > 0 && chosenVolunteers.length === 0;

  const summary = [
    leaving > 0 && `${pluralize(leaving, "pessoa sai", "pessoas saem")} do sorteio.`,
    arriving > 0 && `${pluralize(arriving, "pessoa entra", "pessoas entram")} e ${arriving === 1 ? "recebe" : "recebem"} o resultado.`,
    updates > 0 && `${pluralize(updates, "atualização vai", "atualizações vão")} para quem teve o alvo trocado.`,
  ]
    .filter(Boolean)
    .join(" ");

  function confirm() {
    setError(null);
    startTransition(async () => {
      const result = await attempt(() =>
        adjustDrawAction(eventId, {
          absentIds: [...absent],
          joiningIds: [...joining],
          volunteerIds: chosenVolunteers,
          names: Object.fromEntries([...joining].filter((id) => names[id]).map((id) => [id, names[id]])),
          newPeople,
          consent,
        }),
      );
      // Success redirects to the Event, so only a refusal comes back.
      if (result.error) setError(result.error);
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <Group hint="Quem tirou essas pessoas recebe um novo nome no WhatsApp." title="Quem não veio">
        <Card className="p-0">
          <ul className="divide-separator divide-y">
            {inChain.map((person) => (
              <PersonCheckbox
                isSelected={absent.has(person.id)}
                key={person.id}
                onChange={(on) => setAbsent((current) => toggled(current, person.id, on))}
                person={person}
              />
            ))}
          </ul>
        </Card>
      </Group>

      <Group hint="Entram direto no sorteio, sem formulário, e recebem o resultado no WhatsApp." title="Quem entra">
        {outside.length > 0 && (
          <Card className="p-0">
            <ul className="divide-separator divide-y">
              {outside.map((person) => (
                <PersonCheckbox
                  isSelected={joining.has(person.id)}
                  key={person.id}
                  onChange={(on) => setJoining((current) => toggled(current, person.id, on))}
                  person={person}
                >
                  {person.needsName && joining.has(person.id) && (
                    <TextField
                      className="pb-3"
                      fullWidth
                      isRequired
                      onChange={(value) => setNames((current) => ({ ...current, [person.id]: value }))}
                      value={names[person.id] ?? ""}
                      variant="secondary"
                    >
                      <Label>Nome</Label>
                      <Input placeholder="Nome e sobrenome" />
                      <Description>Quem tirar essa pessoa recebe esse nome.</Description>
                    </TextField>
                  )}
                </PersonCheckbox>
              ))}
            </ul>
          </Card>
        )}
        <Card className="gap-3 p-4">
          <TextField fullWidth onChange={setNewPeople} value={newPeople} variant="secondary">
            <Label>Pessoas novas</Label>
            <TextArea placeholder={"Ana Souza, 48 99999-0001"} rows={3} />
            <Description>Nome e número, uma por linha. Quem tirar a pessoa recebe esse nome.</Description>
          </TextField>
          {newPeople.trim() && (
            <Checkbox isSelected={consent} onChange={setConsent} variant="secondary">
              <Checkbox.Content className="min-h-10 text-sm">
                <Checkbox.Control>
                  <Checkbox.Indicator />
                </Checkbox.Control>
                Essas pessoas concordaram em participar
              </Checkbox.Content>
            </Checkbox>
          )}
        </Card>
      </Group>

      {extras > 0 && (
        <Group
          hint={`Entra${extras === 1 ? " 1 pessoa" : `m ${extras} pessoas`} a mais do que saiu, então alguém que está aqui troca de pessoa e recebe uma atualização. Escolha quem ainda não comprou presente, ou você mesmo. Você fica sabendo que essa pessoa tirou alguém que entrou.`}
          title="Quem tira quem entra a mais"
        >
          <Card className="p-0">
            <ul className="divide-separator divide-y">
              {present.map((person) => (
                <PersonCheckbox
                  isSelected={volunteers.has(person.id)}
                  key={person.id}
                  onChange={(on) => setVolunteers((current) => toggled(current, person.id, on))}
                  person={person}
                />
              ))}
            </ul>
          </Card>
        </Group>
      )}

      <div className="flex flex-col gap-3">
        {!nothing && (
          <p className="text-muted text-sm tabular-nums">
            {tooFew
              ? "O sorteio precisa continuar com pelo menos 2 pessoas."
              : needsVolunteer
                ? "Escolha quem tira quem entra a mais."
                : summary}
          </p>
        )}
        <Button className="w-full sm:w-auto sm:self-start" isDisabled={nothing || tooFew || needsVolunteer} onPress={dialog.open}>
          Ajustar sorteio
        </Button>
      </div>

      <AlertDialog.Backdrop isOpen={dialog.isOpen} onOpenChange={dialog.setOpen}>
        <AlertDialog.Container>
          <AlertDialog.Dialog className="sm:max-w-[400px]">
            <AlertDialog.Header>
              <AlertDialog.Heading>Ajustar o sorteio?</AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="flex flex-col gap-2">
              <p>{summary} As mensagens saem no WhatsApp agora, e não dá para desfazer.</p>
              {error && <FormMessage status="danger">{error}</FormMessage>}
            </AlertDialog.Body>
            <AlertDialog.Footer>
              <Button slot="close" variant="tertiary">
                Cancelar
              </Button>
              <Button isPending={pending} onPress={confirm}>
                Ajustar
              </Button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </div>
  );
}
