import { formatPhone } from "./display-name";

/**
 * The note the admin pastes in the group before anyone gets a message from a number they don't know.
 * The number is null until WHATSAPP_DISPLAY_NUMBER is set, at go-live. With the Join link on, it says how to join.
 */
export function headsUpMessage(
  event: { name: string; organizerName: string },
  whatsappNumber: string | null,
  joinUrl: string | null = null,
): string {
  const from = whatsappNumber ? ` do número ${formatPhone(whatsappNumber)}` : "";
  const message =
    `Oi, pessoal! ${event.organizerName} vai organizar o amigo secreto ${event.name} pelo WhatsApp. ` +
    `Vocês vão receber uma mensagem${from} com um botão para responder. Pode confiar, é por lá mesmo.`;
  return joinUrl ? `${message} Para entrar, abra este link e envie a mensagem que aparece no WhatsApp: ${joinUrl}` : message;
}
