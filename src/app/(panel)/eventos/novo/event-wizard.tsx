"use client";

import { Pencil } from "@gravity-ui/icons";
import { Button, Card, Description, FieldError, Form, Input, Label, TextField } from "@heroui/react";
import { Stepper } from "@heroui-pro/react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { parseDeadlineInput } from "@/domain/events/deadline";
import {
  cleanOptionList,
  eventNameError,
  MAX_NAME_LENGTH,
  MAX_OPTIONS,
  optionListError,
  organizerNameError,
  priceRangesLookOutOfOrder,
  scheduleError,
} from "@/domain/events/rules";
import { formatDeadline } from "@/lib/format";
import { IconAction } from "../../_components/icon-action";
import { AutoDrawSwitch } from "../[id]/_settings/auto-draw-switch";
import { FormMessage } from "../[id]/_settings/details-form";
import { createEventAction } from "./actions";
import { newRow, OptionRows, type OptionRow } from "./option-rows";

const STEPS = ["Evento", "Variações", "Faixas", "Prazo", "Revisão"] as const;
const LAST_STEP = STEPS.length - 1;

const values = (rows: OptionRow[]) => rows.map((row) => row.value);

export function EventWizard() {
  const router = useRouter();
  const [step, setStep] = useState(0);
  /** Once the admin has seen the review, fixing one step goes straight back to it. */
  const [reviewed, setReviewed] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [name, setName] = useState("");
  const [organizerName, setOrganizerName] = useState("");
  const [variations, setVariations] = useState<OptionRow[]>(() => [newRow()]);
  const [priceRanges, setPriceRanges] = useState<OptionRow[]>(() => [newRow()]);
  const [deadline, setDeadline] = useState("");
  const [autoDraw, setAutoDraw] = useState(false);

  const deadlineAt = deadline ? parseDeadlineInput(deadline) : null;
  const nameError = eventNameError(name);
  const organizerError = organizerNameError(organizerName);
  const variationsError = optionListError("variation", values(variations));
  const priceRangesError = optionListError("priceRange", values(priceRanges));
  const outOfOrder = priceRangesLookOutOfOrder(cleanOptionList(values(priceRanges)));

  function scheduleProblem(): string | null {
    if (deadline && !deadlineAt) return "Esse prazo não é uma data válida.";
    return scheduleError(deadlineAt, autoDraw, new Date());
  }

  function stepIsValid(index: number): boolean {
    if (index === 0) return !nameError && !organizerError;
    if (index === 1) return !variationsError;
    if (index === 2) return !priceRangesError;
    if (index === 3) return !scheduleProblem();
    return true;
  }

  /** Back is always free. Forward stops at the first step with a problem, showing what it is. */
  function goTo(target: number) {
    for (let index = step; index < target; index += 1) {
      if (!stepIsValid(index)) {
        setStep(index);
        setShowErrors(true);
        return;
      }
    }
    setStep(target);
    if (target === LAST_STEP) setReviewed(true);
    setShowErrors(false);
    setSubmitError(null);
  }

  function changeDeadline(value: string) {
    setDeadline(value);
    if (!value) setAutoDraw(false);
  }

  function submit() {
    setSubmitError(null);
    startTransition(async () => {
      const result = await createEventAction({
        name,
        organizerName,
        variations: values(variations),
        priceRanges: values(priceRanges),
        deadline,
        autoDraw,
      });
      // A success redirects, so getting here means the command refused.
      setSubmitError(result.error);
    });
  }

  function forwardLabel(): string {
    if (step === LAST_STEP) return "Criar evento";
    return reviewed ? "Ir para a revisão" : "Continuar";
  }

  return (
    // "aria": with native validation, a refused value would block the browser from resubmitting.
    <Form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (step === LAST_STEP) submit();
        else goTo(reviewed ? LAST_STEP : step + 1);
      }}
      validationBehavior="aria"
    >
      <Card className="gap-5 p-4 sm:p-6">
        {/* Five names don't fit a small phone, so there it names only the current step. Each indicator still takes a thumb. */}
        <Stepper
          aria-label="Etapas do novo evento"
          className="[&_[data-slot=stepper-step-button]]:min-h-10 [&_[data-slot=stepper-step-button]]:min-w-10"
          currentStep={step}
          onStepChange={goTo}
          size="sm"
        >
          {STEPS.map((title, index) => (
            <Stepper.Step key={title}>
              <Stepper.Indicator />
              <Stepper.Content>
                <Stepper.Title className={`text-xs sm:text-sm ${index === step ? "" : "max-[399px]:sr-only"}`}>
                  {title}
                </Stepper.Title>
              </Stepper.Content>
              <Stepper.Separator />
            </Stepper.Step>
          ))}
        </Stepper>

        {step === 0 && (
          <>
            <StepIntro
              description="O nome e a organização aparecem no convite que cada pessoa recebe."
              title="Qual é o evento?"
            />
            <TextField
              fullWidth
              isInvalid={showErrors && Boolean(nameError)}
              isRequired
              name="name"
              onChange={setName}
              value={name}
              variant="secondary"
            >
              <Label>Nome do evento</Label>
              <Input maxLength={MAX_NAME_LENGTH} placeholder="Natal da família" />
              <FieldError>{nameError}</FieldError>
            </TextField>
            <TextField
              fullWidth
              isInvalid={showErrors && Boolean(organizerError)}
              isRequired
              name="organizerName"
              onChange={setOrganizerName}
              value={organizerName}
              variant="secondary"
            >
              <Label>Organização</Label>
              <Input maxLength={MAX_NAME_LENGTH} placeholder="Pedro" />
              <FieldError>{organizerError}</FieldError>
            </TextField>
          </>
        )}

        {step === 1 && (
          <>
            <StepIntro
              description="Cada pessoa marca as que aceita, e a mais marcada vence."
              title="Quais variações vão para a votação?"
            />
            <OptionRows
              addLabel="Adicionar variação"
              max={MAX_OPTIONS.variation}
              onChange={setVariations}
              placeholders={["Amigo Secreto", "Inimigo Secreto", "Amigolate"]}
              rowLabel="Variação"
              rows={variations}
            />
            {showErrors && variationsError && <FormMessage status="danger">{variationsError}</FormMessage>}
          </>
        )}

        {step === 2 && (
          <>
            <StepIntro
              description="Da menor para a maior: em um empate, vale a primeira da lista."
              title="E as faixas de preço?"
            />
            <OptionRows
              addLabel="Adicionar faixa"
              max={MAX_OPTIONS.priceRange}
              onChange={setPriceRanges}
              ordered
              placeholders={["Até R$ 50", "R$ 50 a R$ 100", "R$ 100 a R$ 200"]}
              rowLabel="Faixa"
              rows={priceRanges}
            />
            {outOfOrder && (
              <FormMessage status="warning">Parece fora de ordem. Coloque a faixa mais barata primeiro.</FormMessage>
            )}
            {showErrors && priceRangesError && <FormMessage status="danger">{priceRangesError}</FormMessage>}
          </>
        )}

        {step === 3 && (
          <>
            <StepIntro
              description="Opcional. O formulário fecha sozinho no prazo, e dá para mudar depois."
              title="Tem prazo para responder?"
            />
            <TextField
              fullWidth
              isInvalid={showErrors && Boolean(scheduleProblem()) && Boolean(deadline)}
              name="deadline"
              onChange={changeDeadline}
              type="datetime-local"
              value={deadline}
              variant="secondary"
            >
              <Label>Prazo para responder</Label>
              <Input />
              <Description>Horário de Brasília.</Description>
              <FieldError>{scheduleProblem()}</FieldError>
            </TextField>
            <AutoDrawSwitch
              hint={deadline ? "O sorteio roda sozinho quando o prazo acabar." : "Defina um prazo para poder ligar."}
              isDisabled={!deadline}
              isSelected={autoDraw}
              onChange={setAutoDraw}
            />
          </>
        )}

        {step === LAST_STEP && (
          <>
            <StepIntro description="Dá para mudar tudo isso até o envio do formulário." title="Tudo certo?" />
            <div className="divide-separator flex flex-col divide-y">
              <ReviewRow label="Evento" onEdit={() => goTo(0)}>
                <p>{name}</p>
                <p className="text-muted text-sm font-normal">Organização: {organizerName}</p>
              </ReviewRow>
              <ReviewRow label="Variações" onEdit={() => goTo(1)}>
                <ReviewList labels={cleanOptionList(values(variations))} />
              </ReviewRow>
              <ReviewRow label="Faixas de preço" onEdit={() => goTo(2)}>
                <ReviewList labels={cleanOptionList(values(priceRanges))} />
              </ReviewRow>
              <ReviewRow label="Prazo" onEdit={() => goTo(3)}>
                <p className="tabular-nums">{deadlineAt ? formatDeadline(deadlineAt) : "Sem prazo"}</p>
                {autoDraw && <p className="text-muted text-sm font-normal">Com sorteio automático</p>}
              </ReviewRow>
            </div>
            {submitError && <FormMessage status="danger">{submitError}</FormMessage>}
          </>
        )}
      </Card>

      {/* In the thumb's reach on a phone. The shell's bottom padding is taller than this, so it never covers the end of a step. */}
      <div className="bg-background/90 border-separator fixed inset-x-0 bottom-0 z-30 flex gap-3 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md sm:static sm:justify-end sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <Button
          className="flex-1 sm:flex-none"
          isDisabled={pending}
          onPress={() => (step === 0 ? router.push("/") : goTo(step - 1))}
          variant="outline"
        >
          {step === 0 ? "Cancelar" : "Voltar"}
        </Button>
        <Button className="flex-1 sm:flex-none" isPending={pending} type="submit">
          {forwardLabel()}
        </Button>
      </div>
    </Form>
  );
}

/** The step's one question, in the same voice as the stage card's headline. */
function StepIntro({ title, description }: { title: string; description: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="font-display text-[1.375rem] leading-snug font-semibold text-balance">{title}</h2>
      <p className="text-muted text-sm">{description}</p>
    </div>
  );
}

function ReviewRow({
  label,
  onEdit,
  children,
}: {
  label: string;
  onEdit: () => void;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={label} className="flex items-start gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h3 className="text-muted text-sm font-normal">{label}</h3>
        <div className="font-medium [overflow-wrap:anywhere]">{children}</div>
      </div>
      <IconAction label={`Editar ${label.toLowerCase()}`} onPress={onEdit} tooltip="Editar">
        <Pencil />
      </IconAction>
    </section>
  );
}

function ReviewList({ labels }: { labels: string[] }) {
  return (
    <ol className="flex flex-col gap-0.5">
      {labels.map((label) => (
        <li key={label}>{label}</li>
      ))}
    </ol>
  );
}
