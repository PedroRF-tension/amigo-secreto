import { buttonVariants } from "@heroui/styles";
import Link from "next/link";
import { db } from "@/db";
import { listPeopleWithStatus } from "@/domain/delivery/queries";
import { OUT_OF_THE_DRAW } from "@/domain/delivery/derive";
import { inviteFunnel } from "@/domain/delivery/funnel";
import { DRAW_BLOCKER_TEXT, drawBlocker } from "@/domain/draw/decision";
import { listResults } from "@/domain/draw/results";
import { starterCandidates, starterSummary } from "@/domain/draw/starter";
import { listPeople, listPriceRanges, listVariations, type EventRow } from "@/domain/events/queries";
import { MIN_PEOPLE_TO_SEND } from "@/domain/invites";
import { tally } from "@/domain/tally";
import { loadTallySnapshot } from "@/domain/tally-snapshot";
import { formatDeadline, pluralize } from "@/lib/format";
import { whatsappConfig } from "@/whatsapp/config";
import { StatGrid } from "../../../_components/stat-grid";
import { drawAction } from "../_actions/draw";
import { AddPeople } from "../_areas/add-people";
import { CloseAction } from "../_components/close-action";
import { ConfirmSendButton } from "../_components/confirm-send-button";
import { ReopenAction } from "../_components/reopen-action";
import { remindPendingAction, sendFormAction } from "../invite-actions";
import { StageCard, StageFacts, StageMeter } from "./stage-card";
import { StarterBlock } from "./starter-block";

async function DraftPanel({ event }: { event: EventRow }) {
  const people = await listPeople(event.id);
  const enough = people.length >= MIN_PEOPLE_TO_SEND;
  const send = (
    <ConfirmSendButton
      action={sendFormAction.bind(null, event.id)}
      body={`${pluralize(people.length, "pessoa recebe", "pessoas recebem")} o convite no WhatsApp agora, e o evento passa a aceitar respostas.`}
      className="w-full"
      confirmLabel="Enviar"
      heading="Enviar formulário?"
      isDisabled={!enough || whatsappConfig() === null}
      label="Enviar formulário"
      variant={enough ? "primary" : "outline"}
    />
  );

  if (enough) {
    return (
      <StageCard
        actions={send}
        description={`${pluralize(people.length, "pessoa recebe", "pessoas recebem")} o convite no WhatsApp, e dá para adicionar mais depois.`}
        stage="draft"
        title="Pronto para enviar"
      />
    );
  }

  return (
    <StageCard
      actions={
        <>
          <AddPeople emphasis="primary" event={event} />
          {send}
        </>
      }
      description={`Adicione pelo menos ${MIN_PEOPLE_TO_SEND} pessoas para enviar.`}
      stage="draft"
      title={people.length === 0 ? "Quem vai participar?" : "Falta mais gente"}
    />
  );
}

/** What the deadline means right now, in one line. */
function deadlineLine({ deadlineAt, autoDraw }: EventRow): string {
  if (!deadlineAt) return "Sem prazo: você fecha quando quiser.";
  return `Fecha em ${formatDeadline(deadlineAt)}${autoDraw ? ", com sorteio automático" : ""}.`;
}

async function CollectingPanel({ event }: { event: EventRow }) {
  const people = await listPeopleWithStatus(event);
  const funnel = inviteFunnel(people);
  // Without WhatsApp nothing can go out, so nobody counts as someone to remind.
  const pending = whatsappConfig() ? people.filter((person) => person.canResend).length : 0;
  const everyone = funnel.total > 0 && funnel.answered === funnel.total;

  return (
    <StageCard
      actions={
        pending > 0 ? (
          <>
            <ConfirmSendButton
              action={remindPendingAction.bind(null, event.id)}
              body={`${pluralize(pending, "pessoa recebe", "pessoas recebem")} o convite de novo no WhatsApp. Quem já respondeu não recebe nada.`}
              className="w-full"
              confirmLabel="Lembrar"
              heading="Lembrar pendentes?"
              label="Lembrar pendentes"
            />
            <CloseAction eventId={event.id} variant="outline" />
          </>
        ) : (
          <CloseAction eventId={event.id} />
        )
      }
      description={
        <>
          {pending > 0 && <span className="tabular-nums">{pluralize(pending, "pessoa pendente", "pessoas pendentes")}. </span>}
          {deadlineLine(event)}
        </>
      }
      stage="collecting"
      title={everyone ? "Todo mundo respondeu" : `${funnel.answered} de ${funnel.total} ${funnel.answered === 1 ? "respondeu" : "responderam"}`}
    >
      {funnel.total > 0 && (
        <>
          <StageMeter label="Respostas" total={funnel.total} value={funnel.answered} />
          <StatGrid
            label="Andamento dos convites"
            stats={[
              { label: "Enviados", value: funnel.invited },
              { label: "Entregues", value: funnel.delivered },
              { label: "Leram", value: funnel.read },
              { label: "Abriram", value: funnel.opened },
            ]}
          />
          {funnel.failed > 0 && (
            <p className="text-danger text-sm tabular-nums">
              {funnel.failed === 1 ? "1 convite falhou" : `${funnel.failed} convites falharam`}. Lembrar envia de novo.
            </p>
          )}
        </>
      )}
    </StageCard>
  );
}

async function ClosedPanel({ event }: { event: EventRow }) {
  const [snapshot, variations, priceRanges] = await Promise.all([
    loadTallySnapshot(db(), event),
    listVariations(event.id),
    listPriceRanges(event.id),
  ]);
  const result = tally(snapshot);
  const blocker = drawBlocker(result);
  const variation = variations.find((option) => option.id === result.variation.winnerId)?.label;
  const priceRange = priceRanges.find((option) => option.id === result.priceRange.winnerId)?.label;
  const results = pluralize(result.eligibleIds.length, "pessoa recebe", "pessoas recebem");
  const notices = result.leftOutIds.length
    ? ` e ${pluralize(result.leftOutIds.length, "pessoa recebe", "pessoas recebem")} o aviso de fora`
    : "";
  const autoDrawFailed = Boolean(event.autoDrawBlockedReason && blocker);

  return (
    <StageCard
      actions={
        <>
          <ConfirmSendButton
            action={drawAction.bind(null, event.id)}
            body={`${variation}, ${priceRange}. ${results} o resultado${notices} no WhatsApp agora. Depois disso, não dá para desfazer.`}
            className="w-full"
            confirmLabel="Sortear"
            heading="Fazer o sorteio?"
            isDisabled={blocker !== null || whatsappConfig() === null}
            label="Sortear"
          />
          <ReopenAction autoDraw={event.autoDraw} deadlineAt={event.deadlineAt} eventId={event.id} />
        </>
      }
      description={
        blocker
          ? `${DRAW_BLOCKER_TEXT[blocker]}${autoDrawFailed ? " Ou reabra o formulário." : ""}`
          : "Confira a apuração. Depois do sorteio, só dá para mudar tirando alguém."
      }
      stage="closed"
      title={autoDrawFailed ? "O sorteio automático não rodou" : blocker ? "Falta uma decisão" : "Pronto para sortear"}
    >
      <StageFacts
        facts={[
          { label: "Variação", value: variation ?? "A definir" },
          { label: "Faixa de preço", value: priceRange ?? "A definir" },
          { label: "Participam", value: String(result.eligibleIds.length) },
        ]}
      />
    </StageCard>
  );
}

async function DrawnPanel({ event }: { event: EventRow }) {
  const [rows, variations, priceRanges, starter, candidates] = await Promise.all([
    listResults(event.id),
    listVariations(event.id),
    listPriceRanges(event.id),
    starterSummary(event),
    starterCandidates(event.id),
  ]);
  // Someone taken out afterwards isn't waiting on anything. Their row stays in the list below.
  const sent = rows.filter((row) => row.status.label !== OUT_OF_THE_DRAW.label);
  const read = sent.filter((row) => row.status.label === "Lido").length;
  const delivered = read + sent.filter((row) => row.status.label === "Entregue").length;
  const failed = sent.filter((row) => row.status.label === "Falhou").length;

  return (
    <StageCard
      actions={
        <Link className={`${buttonVariants({ variant: "outline" })} w-full no-underline`} href={`/eventos/${event.id}/ajustar`}>
          Ajustar sorteio
        </Link>
      }
      description="Quem tirou quem fica em segredo, inclusive para você."
      stage="drawn"
      title={failed > 0 ? (failed === 1 ? "1 mensagem não chegou" : `${failed} mensagens não chegaram`) : "Sorteio feito"}
    >
      {sent.length > 0 && (
        <>
          <StageMeter label="Mensagens entregues" total={sent.length} value={delivered} />
          <StatGrid
            label="Andamento das mensagens"
            stats={[
              { label: "Enviadas", value: sent.length },
              { label: "Entregues", value: delivered },
              { label: "Lidas", value: read },
              { label: "Falharam", value: failed },
            ]}
          />
        </>
      )}
      <StageFacts
        facts={[
          { label: "Variação", value: variations.find((option) => option.id === event.chosenVariationId)?.label ?? "Não definida" },
          { label: "Faixa de preço", value: priceRanges.find((option) => option.id === event.chosenPriceRangeId)?.label ?? "Não definida" },
        ]}
      />
      <StarterBlock
        canSend={whatsappConfig() !== null}
        candidates={candidates}
        eventId={event.id}
        starter={
          starter && {
            id: event.starterPersonId!,
            name: starter.name,
            announcedAt: starter.announcedAt && formatDeadline(starter.announcedAt),
            audience: starter.audience,
            total: starter.messages.total,
            failed: starter.messages.failed,
          }
        }
      />
    </StageCard>
  );
}

export function StagePanel({ event }: { event: EventRow }) {
  switch (event.stage) {
    case "draft":
      return <DraftPanel event={event} />;
    case "collecting":
      return <CollectingPanel event={event} />;
    case "closed":
      return <ClosedPanel event={event} />;
    case "drawn":
      return <DrawnPanel event={event} />;
  }
}
