import { claimAnswerConfirmation } from "@/domain/answers";
import { whatsappConfig } from "../config";
import { markMessageRead, sendTextMessage } from "../graph-client";

function confirmationText(eventName: string): string {
  return `Recebemos sua resposta para o amigo secreto ${eventName}. Avisaremos por aqui quando o sorteio for feito.`;
}

/**
 * Marks a Flow reply as read and confirms a real Answer. A courtesy, sent inside the service window the
 * reply opens, so it never throws: a failure here mustn't make Meta retry the webhook. Logs carry status
 * codes only, because a Drizzle error spells out its parameters, which include the phone number.
 */
export async function acknowledgeFlowReply(messageId: string, flowToken: string): Promise<void> {
  const config = whatsappConfig();
  if (!config) return;

  try {
    if (!(await markMessageRead(config, messageId))) console.error("[whatsapp] couldn't mark a reply as read");

    const claim = await claimAnswerConfirmation(flowToken);
    if (!claim) return;
    const sent = await sendTextMessage(config, { to: claim.phone, body: confirmationText(claim.eventName) });
    if (!sent.ok) console.error("[whatsapp] confirmation not sent:", sent.httpStatus, sent.code);
  } catch (error) {
    console.error("[whatsapp] acknowledging a reply failed:", (error as Error).name);
  }
}
