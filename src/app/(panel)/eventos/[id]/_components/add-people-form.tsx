"use client";

import { CircleCheck, PersonPlus } from "@gravity-ui/icons";
import {
  Button,
  Checkbox,
  Description,
  Disclosure,
  FieldError,
  Form,
  Label,
  Modal,
  TextArea,
  TextField,
  toast,
  Tooltip,
} from "@heroui/react";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import type { AddedPeople } from "@/domain/people/add";
import { FormMessage } from "../_settings/details-form";
import { addPeopleAction } from "../setup-actions";

interface Sheet {
  isOpen: boolean;
  text: string;
  consent: boolean;
  consentMissing: boolean;
  error: string | null;
  report: AddedPeople | null;
}

const CLOSED: Sheet = { isOpen: false, text: "", consent: false, consentMissing: false, error: null, report: null };

/**
 * The sheet's state lives outside the button that opens it, because that button moves. Adding people can cross
 * the minimum to send, which takes the button out of the stage card and puts one in the people list, or fill
 * an empty list, which moves it inside the area. Either way React mounts a new one in the same commit, and
 * state kept in the old one would lose the report it's about to show.
 */
const sheets = new Map<string, Sheet>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // A move subscribes again in the same commit. Leaving the Event doesn't, so that's what forgets the sheet.
    setTimeout(() => {
      if (listeners.size === 0) sheets.clear();
    });
  };
}

function changeSheet(eventId: string, change: Partial<Sheet>) {
  sheets.set(eventId, { ...(sheets.get(eventId) ?? CLOSED), ...change });
  for (const listener of listeners) listener();
}

function addedMessage({ added, invited }: AddedPeople): string {
  const people = added === 1 ? "1 pessoa adicionada." : `${added} pessoas adicionadas.`;
  if (invited === 0) return people;
  return `${people} ${invited === 1 ? "O convite já está na fila." : "Os convites já estão na fila."}`;
}

export function AddPeopleForm({
  eventId,
  collecting,
  emphasis,
  headsUp,
  headsUpHasNumber,
}: {
  eventId: string;
  collecting: boolean;
  /** "primary" fills the stage card; "quiet" is a small round button in the people list's header. */
  emphasis: "primary" | "quiet";
  headsUp: string;
  headsUpHasNumber: boolean;
}) {
  const sheet = useSyncExternalStore(
    subscribe,
    () => sheets.get(eventId) ?? CLOSED,
    () => CLOSED,
  );
  const { isOpen, text, consent, consentMissing, error, report } = sheet;
  const [pending, startTransition] = useTransition();
  // Mounting already open means this button just took over from the other one, so the sheet shouldn't animate in again.
  const [tookOver, setTookOver] = useState(isOpen);
  const stayPut = tookOver ? "animate-none" : "";

  const reportRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (report) reportRef.current?.scrollIntoView({ block: "nearest" });
  }, [report]);

  function open() {
    setTookOver(false);
    changeSheet(eventId, { isOpen: true, report: null, error: null });
  }

  /** Dismissing a paste keeps it for next time. After a report the admin has seen how it went, so it starts over. */
  function setOpen(next: boolean) {
    if (next) return;
    changeSheet(eventId, report ? CLOSED : { isOpen: false });
  }

  function submit() {
    if (!consent) {
      changeSheet(eventId, { consentMissing: true, error: null, report: null });
      return;
    }
    changeSheet(eventId, { consentMissing: false, error: null, report: null });
    startTransition(async () => {
      const outcome = await addPeopleAction(eventId, { text, consent });
      if (!outcome.ok) {
        changeSheet(eventId, { error: outcome.error });
        return;
      }
      if (outcome.invalid.length === 0 && outcome.duplicates.length === 0) {
        // Everything went in: the rows say so, but they can be below the fold on a phone.
        changeSheet(eventId, CLOSED);
        // Not toast.success: that colors the sentence, and status color stays on the icon (DESIGN.md).
        toast(addedMessage(outcome), { indicator: <CircleCheck className="text-success size-4" /> });
        return;
      }
      // What couldn't be read stays in the box to fix. Each new paste needs its own consent.
      changeSheet(eventId, {
        report: outcome,
        text: outcome.invalid.map((item) => item.line).join("\n"),
        consent: false,
      });
    });
  }

  return (
    <>
      {emphasis === "primary" ? (
        <Button className="w-full" onPress={open}>
          Adicionar pessoas
        </Button>
      ) : (
        <Tooltip>
          <Button aria-label="Adicionar pessoas" isIconOnly onPress={open} variant="outline">
            <PersonPlus />
          </Button>
          <Tooltip.Content>Adicionar pessoas</Tooltip.Content>
        </Tooltip>
      )}
      <Modal.Backdrop className={stayPut} isOpen={isOpen} onOpenChange={setOpen}>
        {/* On a phone it's a sheet: flush with the bottom and sides, with a sliver of the page left above it. */}
        <Modal.Container className={`px-0 pt-6 pb-0 sm:p-10 ${stayPut}`} placement="auto" scroll="inside">
          <Modal.Dialog className="rounded-b-none px-4 pt-5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-b-3xl sm:p-6">
            <Modal.Header className="gap-1">
              <Modal.Heading className="text-lg font-semibold">Adicionar pessoas</Modal.Heading>
              {collecting && (
                <p className="text-muted text-sm">O formulário está aberto: elas recebem o convite em seguida.</p>
              )}
            </Modal.Header>
            <Modal.Body>
              <Form
                className="flex flex-col gap-3"
                id="add-people"
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
                validationBehavior="aria"
              >
                {error && <FormMessage status="danger">{error}</FormMessage>}
                {report && (
                  <div className="flex flex-col gap-2" ref={reportRef}>
                    <AddedReport report={report} />
                  </div>
                )}
                <TextField
                  fullWidth
                  onChange={(value) => changeSheet(eventId, { text: value })}
                  value={text}
                  variant="secondary"
                >
                  <Label>Números</Label>
                  <TextArea placeholder={"Ana Souza, 48 99999-0001\n(48) 98888-0002"} rows={report ? 3 : 5} />
                  <Description>
                    Um ou vários, em qualquer formato. Sem código do país, vale o +55. O nome é opcional e só aparece no
                    painel.
                  </Description>
                </TextField>
                <HeadsUp hasNumber={headsUpHasNumber} message={headsUp} />
              </Form>
            </Modal.Body>
            {/* Pinned under the scrolling body, so the consent and the buttons stay in reach whatever's above them. */}
            <Modal.Footer className="mt-3 flex-col items-stretch gap-2">
              <Checkbox
                isInvalid={consentMissing}
                isSelected={consent}
                onChange={(value) => changeSheet(eventId, { consent: value, ...(value ? { consentMissing: false } : {}) })}
                variant="secondary"
              >
                <Checkbox.Content className="min-h-10">
                  <Checkbox.Control>
                    <Checkbox.Indicator />
                  </Checkbox.Control>
                  Essas pessoas concordaram em participar
                </Checkbox.Content>
                <FieldError className="text-danger">Confirme antes de adicionar.</FieldError>
              </Checkbox>
              <div className="flex gap-2 sm:justify-end">
                <Button className="flex-1 sm:flex-none" slot="close" variant="tertiary">
                  {report ? "Concluir" : "Cancelar"}
                </Button>
                <Button
                  className="flex-1 sm:flex-none"
                  form="add-people"
                  isDisabled={!text.trim()}
                  isPending={pending}
                  type="submit"
                >
                  Adicionar
                </Button>
              </div>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </>
  );
}

function AddedReport({ report }: { report: AddedPeople }) {
  const { added, invalid, duplicates } = report;
  return (
    <>
      {added > 0 && <FormMessage status="success">{addedMessage(report)}</FormMessage>}
      {invalid.length > 0 && <ReportedLines lines={invalid} status="danger" title="Não deu para ler" />}
      {duplicates.length > 0 && <ReportedLines lines={duplicates} status="warning" title="Já estavam na lista" />}
    </>
  );
}

function ReportedLines({
  title,
  lines,
  status,
}: {
  title: string;
  lines: { line: string; reason: string }[];
  status: "danger" | "warning";
}) {
  return (
    <FormMessage status={status}>
      {/* Spans all the way down: Alert.Description renders a span, which can't hold a list. */}
      <span className="block font-medium">{title}</span>
      {lines.map((item, index) => (
        <span className="mt-0.5 block [overflow-wrap:anywhere]" key={`${index}-${item.line}`}>
          {item.line} <span className="text-muted">({item.reason})</span>
        </span>
      ))}
    </FormMessage>
  );
}

/** The note for the group chat, tucked away so it doesn't push the form around. */
function HeadsUp({ message, hasNumber }: { message: string; hasNumber: boolean }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(message);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }

  return (
    <Disclosure>
      <Disclosure.Heading>
        <Button className="text-foreground w-full justify-between bg-transparent px-0 font-medium" slot="trigger" variant="ghost">
          Aviso para o grupo
          <Disclosure.Indicator className="text-muted" />
        </Button>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body className="flex flex-col items-start gap-2 p-[3px]">
          <p className="text-muted text-xs">Cole no grupo antes do convite, para ninguém estranhar o número.</p>
          <p className="text-foreground text-sm break-words select-text">{message}</p>
          {!hasNumber && <p className="text-muted text-xs">O número do WhatsApp ainda não foi configurado.</p>}
          {copy === "failed" && <p className="text-danger text-sm">Não deu para copiar. Selecione o texto acima.</p>}
          <Button onPress={copyMessage} variant="outline">
            {copy === "copied" ? "Copiado" : "Copiar aviso"}
          </Button>
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  );
}
