import { Check, FileText } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
import { EmptyState } from "@heroui-pro/react";
import { notFound } from "next/navigation";
import { z } from "zod";
import { formProgress, getPersonAnswer } from "@/domain/answers";
import { listPeopleWithStatus } from "@/domain/delivery/queries";
import { repairOption, type RepairOption } from "@/domain/draw/repair-chain";
import { getEvent } from "@/domain/events/queries";
import { knownName } from "@/domain/people/display-name";
import type { Stage } from "@/domain/stage";
import { requireAdmin } from "@/lib/admin/auth";
import { formatDeadline } from "@/lib/format";
import { whatsappConfig } from "@/whatsapp/config";
import { PageHeader } from "../../../../_components/page-header";
import { StatusGlyph, StatusText } from "../../../../_components/status-display";
import { ConfirmSendButton } from "../../_components/confirm-send-button";
import { RefreshPoller } from "../../_components/refresh-poller";
import { resendInvitesAction } from "../../invite-actions";
import { PersonEditor } from "./person-editor";

type Answer = NonNullable<Awaited<ReturnType<typeof getPersonAnswer>>>;

const OVERRIDE = { include: "Incluída pela organização", exclude: "Excluída pela organização" };

const REPAIR_BLOCKED: Record<Exclude<RepairOption, "available">, string> = {
  too_few_people: "Com só 2 pessoas no sorteio, não dá para tirar ninguém.",
  not_in_chain: "Essa pessoa não está no sorteio, e depois dele não dá para remover quem ficou de fora.",
};

function removalBlockedReason(answered: boolean, removed: boolean, repair: RepairOption | null): string | null {
  if (removed) return "Essa pessoa já saiu do sorteio.";
  if (repair) return repair === "available" ? null : REPAIR_BLOCKED[repair];
  return answered ? "Essa pessoa já respondeu, então não pode ser removida." : null;
}

/** Why there's no Answer here, which depends on whether one can still arrive. */
function waitingLine(stage: Stage, openedAt: Date | null): string {
  const canStillAnswer = stage === "collecting";
  if (openedAt) {
    return `Abriu o formulário em ${formatDeadline(openedAt)}, mas ${canStillAnswer ? "ainda não enviou" : "não enviou"}.`;
  }
  if (canStillAnswer) return "A resposta aparece aqui quando a pessoa enviar o formulário.";
  return stage === "draft" ? "O formulário ainda não foi enviado." : "O formulário fechou sem resposta dessa pessoa.";
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="text-muted text-sm">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function AnswerCard({ person }: { person: Answer }) {
  return (
    <Card className="p-0">
      <dl className="divide-separator divide-y *:px-4 *:py-3">
        <Fact label="Variações">
          {person.votes.length > 0 ? (
            <ul className="flex flex-col gap-1">
              {person.votes.map((vote) => (
                <li className="flex items-start gap-2" key={vote}>
                  <Check className="text-accent mt-1 size-4 shrink-0" />
                  <span className="min-w-0 break-words">{vote}</span>
                </li>
              ))}
            </ul>
          ) : (
            <span className="text-muted">Nenhuma marcada</span>
          )}
        </Fact>
        <Fact label="Faixa de preço">{person.priceRange ?? <span className="text-muted">Sem faixa de preço</span>}</Fact>
        <Fact label="Observação">
          {person.observation ? (
            <span className="whitespace-pre-wrap">{person.observation}</span>
          ) : (
            <span className="text-muted">Sem observações</span>
          )}
        </Fact>
        {(person.openedAt || person.answeredAt) && (
          <div className="grid grid-cols-2 gap-3">
            {person.openedAt && (
              <Fact label="Abriu em">
                <span className="tabular-nums">{formatDeadline(person.openedAt)}</span>
              </Fact>
            )}
            {person.answeredAt && (
              <Fact label="Respondeu em">
                <span className="tabular-nums">{formatDeadline(person.answeredAt)}</span>
              </Fact>
            )}
          </div>
        )}
      </dl>
    </Card>
  );
}

export default async function PersonPage({ params }: { params: Promise<{ id: string; personId: string }> }) {
  await requireAdmin();
  const { id, personId } = await params;
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(personId).success) notFound();

  const [event, person] = await Promise.all([getEvent(id), getPersonAnswer(id, personId)]);
  if (!event || !person) notFound();

  const [people, repair] = await Promise.all([
    // Invites only, on purpose: a per-person status of any other kind would reveal the draw (docs/adr/0004).
    listPeopleWithStatus(event),
    event.stage === "drawn" ? repairOption(id, personId) : null,
  ]);
  const standing = people.find((candidate) => candidate.id === personId);
  if (!standing) notFound();

  const progress = formProgress(person);
  const answered = progress === "completed";
  // Old rows can still say this person didn't want in, so nobody's waiting on them.
  const notParticipating = person.answerStatus === "declined";
  const waiting = !answered && !notParticipating;
  // These overrides are already the status, so it says so once, with who decided.
  const excludedIsStatus = person.override === "exclude" && !person.removedFromDrawAt;
  const includedIsStatus = person.override === "include" && notParticipating && !person.removedFromDrawAt;
  const overrideIsStatus = excludedIsStatus || includedIsStatus;
  const overrideNote = person.override && !overrideIsStatus ? OVERRIDE[person.override] : null;

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      {waiting && <RefreshPoller />}
      <PageHeader
        back={{ href: `/eventos/${id}`, label: person.eventName }}
        context={standing.phone && <span className="tabular-nums">{standing.phone}</span>}
        title={standing.name}
      />

      <div className="flex items-center gap-3">
        <StatusGlyph status={standing.status} />
        <div className="flex min-w-0 flex-col">
          <StatusText status={overrideIsStatus && person.override ? { label: OVERRIDE[person.override], detail: null } : standing.status} />
          {overrideNote && <span className="text-muted text-sm">{overrideNote}</span>}
        </div>
      </div>

      {answered && <AnswerCard person={person} />}
      {waiting && (
        <Card className="p-0 shadow-none" variant="secondary">
          <EmptyState size="sm">
            <EmptyState.Header>
              <EmptyState.Media variant="icon">
                <FileText />
              </EmptyState.Media>
              <EmptyState.Title>
                {event.stage === "closed" || event.stage === "drawn" ? "Sem resposta" : "Sem resposta ainda"}
              </EmptyState.Title>
              <EmptyState.Description>{waitingLine(event.stage, person.openedAt)}</EmptyState.Description>
            </EmptyState.Header>
            {standing.canResend && whatsappConfig() && (
              <EmptyState.Content>
                <ConfirmSendButton
                  action={resendInvitesAction.bind(null, id, [personId])}
                  body="Essa pessoa recebe o convite no WhatsApp agora."
                  confirmLabel="Reenviar"
                  heading="Reenviar convite?"
                  label="Reenviar convite"
                  variant="outline"
                />
              </EmptyState.Content>
            )}
          </EmptyState>
        </Card>
      )}

      <PersonEditor
        currentName={knownName(person) ?? ""}
        eventId={id}
        name={standing.name}
        personId={personId}
        removalBlockedReason={removalBlockedReason(person.answerStatus !== "none", person.removedFromDrawAt !== null, repair)}
        repairsDraw={repair === "available"}
      />
    </div>
  );
}
