import type { AnswerStatus } from "@/domain/answers";

export type DeliveryState = "queued" | "sent" | "failed" | "delivered" | "read";

export interface OutboxFacts {
  state: "queued" | "sent" | "failed";
  errorCode: number | null;
  errorDetail: string | null;
}

export interface StatusEvent {
  status: string;
  errorCode: number | null;
}

export interface Delivery {
  state: DeliveryState;
  /** True once the message reached the phone. Read implies this even if `delivered` was skipped. */
  delivered: boolean;
  /** Read receipts can be switched off, so no read status never means "not read". */
  read: true | "unknown";
  errorCode: number | null;
  /** The send was dropped because it stopped being needed, such as the Event closing first. */
  cancelled: boolean;
}

/** Marks an outbox row whose send was dropped rather than refused. */
export const NOT_NEEDED = "not_needed";

/**
 * Higher wins, so duplicates and any arrival order give the same answer. Delivery beats failure:
 * a phone that received the message proves it got there, and every retry has its own wamid.
 */
const RANK: Record<string, number> = { sent: 1, failed: 2, delivered: 3, read: 4 };

/** The statuses must belong to the row's current wamid: a retry starts again from its own. */
export function deriveDelivery(outbox: OutboxFacts, statuses: StatusEvent[]): Delivery {
  const best = statuses.reduce((top, event) => Math.max(top, RANK[event.status] ?? 0), 0);
  const failure = statuses.find((event) => event.status === "failed");

  const state: DeliveryState =
    best === RANK.read
      ? "read"
      : best === RANK.delivered
        ? "delivered"
        : best === RANK.failed || outbox.state === "failed"
          ? "failed"
          : outbox.state;

  return {
    state,
    delivered: best >= RANK.delivered,
    read: best === RANK.read ? true : "unknown",
    errorCode: state === "failed" ? (failure?.errorCode ?? outbox.errorCode) : null,
    cancelled: state === "failed" && !failure && outbox.errorDetail === NOT_NEEDED,
  };
}

export type StatusColor = "default" | "success" | "warning" | "danger";

export interface PersonStatus {
  label: string;
  color: StatusColor;
  /** One more fact for the row, when the label alone would mislead. */
  detail: string | null;
}

const NOT_SENT: PersonStatus = { label: "Não enviado", color: "default", detail: null };

/** A message's delivery, in the panel's words. */
export function deliveryStatus(delivery: Delivery | null): PersonStatus {
  if (!delivery) return NOT_SENT;

  switch (delivery.state) {
    case "failed":
      if (delivery.cancelled) return NOT_SENT;
      return {
        label: "Falhou",
        color: "danger",
        detail: delivery.errorCode === 131026 ? "Não foi possível entregar" : "Não foi possível enviar",
      };
    case "queued":
      return { label: "Na fila", color: "default", detail: null };
    case "sent":
      return { label: "Enviado", color: "default", detail: null };
    case "delivered":
      return { label: "Entregue", color: "success", detail: "Leitura desconhecida" };
    case "read":
      return { label: "Lido", color: "success", detail: null };
  }
}

/** Someone a chain repair took out, in every list that names them. It says nothing about who drew them. */
export const OUT_OF_THE_DRAW: PersonStatus = { label: "Fora do sorteio", color: "default", detail: null };

/** What the people list shows. Answers beat delivery, and a failure stays visible until then. */
export function personStatus(
  person: { answerStatus: AnswerStatus; openedAt: Date | null; removedFromDrawAt?: Date | null },
  delivery: Delivery | null,
): PersonStatus {
  if (person.removedFromDrawAt) return OUT_OF_THE_DRAW;
  if (person.answerStatus === "participating") return { label: "Respondeu", color: "success", detail: null };
  if (person.openedAt && delivery?.state !== "failed") return { label: "Abriu", color: "warning", detail: null };
  return deliveryStatus(delivery);
}
