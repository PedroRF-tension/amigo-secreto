import { parseJoinCode } from "@/domain/people/join-code";
import { joinByMessage, type JoinOutcome } from "@/domain/people/join";
import { enqueueOutbox } from "@/jobs/outbox";
import { whatsappConfig } from "../config";
import { markMessageRead, sendTextMessage } from "../graph-client";
import type { WebhookContact, WebhookMessage } from "./payload";

/** Meta's timestamp is when the person sent it, which is when their service window opened. */
function sentAt(message: WebhookMessage): Date {
  const seconds = Number(message.timestamp);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
}

/** The reply to anyone who isn't getting the Form right now. Free, inside the window their message opened. */
export function joinReply(outcome: JoinOutcome): string | null {
  if (outcome.kind === "ignored" || outcome.kind === "invited") return null;
  if (outcome.kind === "inactive") {
    return "Este link de entrada não está mais ativo. Peça um novo a quem organiza o amigo secreto.";
  }
  const { name, organizerName } = outcome.event;
  switch (outcome.kind) {
    case "answered":
      return `Você já respondeu ao amigo secreto ${name}, e a primeira resposta é a que vale. Para mudar algo, fale com ${organizerName}.`;
    case "excluded":
      return `Você não faz parte do amigo secreto ${name}. Se parece um engano, fale com ${organizerName}.`;
    case "closed":
      return `As respostas do amigo secreto ${name} foram encerradas. Fale com ${organizerName} se ainda quiser entrar.`;
    case "drawn":
      return `O sorteio do amigo secreto ${name} já foi realizado. Fale com ${organizerName} se ainda quiser entrar.`;
  }
}

/**
 * Someone tapped a Join link and sent its message. Joining commits first and throws if it can't, so Meta
 * retries. What follows is a courtesy that never throws, because a retry would find the message already
 * handled and answer nothing. Logs carry status codes only: a Drizzle error spells out the phone number.
 */
export async function handleJoinMessage(message: WebhookMessage, contact: WebhookContact | undefined): Promise<void> {
  const code = message.text ? parseJoinCode(message.text.body) : null;
  const waId = contact?.wa_id ?? message.from;
  if (!code || !waId) return;

  let outcome: JoinOutcome;
  try {
    outcome = await joinByMessage({
      wamid: message.id,
      code,
      waId,
      profileName: contact?.profile?.name ?? null,
      receivedAt: sentAt(message),
    });
  } catch {
    throw new Error("Could not handle a join message");
  }
  if (outcome.kind === "ignored") return;
  if (outcome.kind === "invited") await enqueueOutbox(outcome.outboxIds);

  const config = whatsappConfig();
  if (!config) return;
  try {
    if (!(await markMessageRead(config, message.id))) console.error("[whatsapp] couldn't mark a join message as read");
    const reply = joinReply(outcome);
    if (!reply) return;
    const sent = await sendTextMessage(config, { to: waId, body: reply });
    if (!sent.ok) console.error("[whatsapp] join reply not sent:", sent.httpStatus, sent.code);
  } catch (error) {
    console.error("[whatsapp] replying to a join message failed:", (error as Error).name);
  }
}
