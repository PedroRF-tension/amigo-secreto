/**
 * The Form sent as an interactive Flow message rather than a template. Meta only delivers these inside the
 * service window a person's own message opens, and doesn't charge for them there. Shared with the simulator,
 * so the two agree on the shape.
 */
export interface FlowMessage {
  type: "flow";
  body: string;
  flowToken: string;
}

export const FLOW_MESSAGE_CTA = "Responder";
export const FLOW_MESSAGE_FOOTER = "Mensagem automática do amigo secreto";
/** Meta's limit for an interactive message's body. */
export const FLOW_MESSAGE_BODY_MAX = 1024;

/** Line breaks in what the admin typed would break the layout, as in a template parameter. */
const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

export function flowInviteMessage(
  event: { name: string; organizerName: string },
  person: { flowToken: string },
): FlowMessage {
  const body =
    `🎁 ${oneLine(event.organizerName)} convidou você para o amigo secreto *${oneLine(event.name)}*.\n\n` +
    "👇 _Use o botão abaixo para responder._";
  return { type: "flow", body: body.slice(0, FLOW_MESSAGE_BODY_MAX), flowToken: person.flowToken };
}

/** The `interactive` object of a Graph API send. `data_exchange` makes the Flow start with our endpoint's INIT. */
export function interactiveFlow(message: FlowMessage, flowId: string) {
  return {
    type: "flow",
    body: { text: message.body },
    footer: { text: FLOW_MESSAGE_FOOTER },
    action: {
      name: "flow",
      parameters: {
        flow_message_version: "3",
        flow_id: flowId,
        flow_token: message.flowToken,
        flow_cta: FLOW_MESSAGE_CTA,
        flow_action: "data_exchange",
      },
    },
  };
}
