import { Shuffle } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
import { EmptyState } from "@heroui-pro/react";
import Link from "next/link";
import { countUpdates, listResults, type ResultRow, type UpdateCounts } from "@/domain/draw/results";
import type { EventRow } from "@/domain/events/queries";
import { pluralize } from "@/lib/format";
import { whatsappConfig } from "@/whatsapp/config";
import { StatusGlyph, StatusText } from "../../../_components/status-display";
import { resendFailedUpdatesAction, resendResultAction } from "../_actions/draw";
import { ConfirmSendButton } from "../_components/confirm-send-button";
import { RefreshPoller } from "../_components/refresh-poller";

/** Only a count: a status on anyone's row would reveal who drew the person removed (docs/adr/0004). */
function Updates({ eventId, counts, canResend }: { eventId: string; counts: UpdateCounts; canResend: boolean }) {
  return (
    <Card className="gap-3 p-4">
      <Card.Header className="p-0">
        <Card.Title className="text-sm font-semibold">Atualizações</Card.Title>
        <Card.Description className="tabular-nums">
          {pluralize(counts.total, "mensagem", "mensagens")} depois de ajustar o sorteio. Para manter o segredo, só
          aparece a contagem.
        </Card.Description>
      </Card.Header>
      {counts.failed > 0 && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-danger text-sm tabular-nums">
            {counts.failed === 1 ? "1 falhou" : `${counts.failed} falharam`}
          </p>
          <ConfirmSendButton
            action={resendFailedUpdatesAction.bind(null, eventId)}
            body="Quem não recebeu a atualização recebe de novo no WhatsApp, com o nome atual."
            confirmLabel="Reenviar"
            heading="Reenviar falhas?"
            isDisabled={!canResend}
            label="Reenviar falhas"
            variant="outline"
          />
        </div>
      )}
    </Card>
  );
}

function Row({ eventId, row, configured }: { eventId: string; row: ResultRow; configured: boolean }) {
  // A failure is the one row asking for this, so it says so in words. On the rest it stays out of the way.
  const failed = row.status.label === "Falhou";
  return (
    <li className="flex items-center gap-3 px-4 py-1">
      <StatusGlyph status={row.status} />
      <Link className="flex min-h-14 min-w-0 flex-1 flex-col justify-center py-2 no-underline" href={`/eventos/${eventId}/pessoas/${row.id}`}>
        <span className="text-sm font-medium break-words">{row.name}</span>
        <StatusText status={row.status} />
      </Link>
      {row.canResend && configured && (
        <ConfirmSendButton
          action={resendResultAction.bind(null, eventId, row.id)}
          body={`${row.name} recebe ${row.kind === "result" ? "o resultado" : "o aviso"} de novo no WhatsApp.`}
          confirmLabel="Reenviar"
          heading="Reenviar mensagem?"
          iconOnly={!failed}
          label="Reenviar"
          variant={failed ? "outline" : "ghost"}
        />
      )}
    </li>
  );
}

function ResultGroup({
  title,
  rows,
  eventId,
  configured,
}: {
  title: string;
  rows: ResultRow[];
  eventId: string;
  configured: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="text-muted px-1 text-xs font-medium">
        {title}
        <span className="ml-1 tabular-nums">{rows.length}</span>
      </h3>
      <Card className="p-0">
        <ul className="divide-separator divide-y">
          {rows.map((row) => (
            <Row configured={configured} eventId={eventId} key={row.id} row={row} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

/** Delivery status and a resend per person, and nothing about who drew whom, not even for the admin. */
export async function ResultsArea({ event }: { event: EventRow }) {
  const [rows, updates] = await Promise.all([listResults(event.id), countUpdates(event.id)]);
  const configured = whatsappConfig() !== null;

  if (rows.length === 0) {
    return (
      <EmptyState>
        <EmptyState.Header>
          <EmptyState.Media variant="icon">
            <Shuffle />
          </EmptyState.Media>
          <EmptyState.Title>Nenhuma mensagem do sorteio</EmptyState.Title>
          <EmptyState.Description>O resultado de cada pessoa aparece aqui quando for enviado.</EmptyState.Description>
        </EmptyState.Header>
      </EmptyState>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <RefreshPoller />
      {updates.total > 0 && <Updates canResend={configured} counts={updates} eventId={event.id} />}
      <ResultGroup
        configured={configured}
        eventId={event.id}
        rows={rows.filter((row) => row.kind === "result")}
        title="Resultado"
      />
      <ResultGroup
        configured={configured}
        eventId={event.id}
        rows={rows.filter((row) => row.kind === "left_out")}
        title="Aviso de fora"
      />
    </div>
  );
}
