import type { WhatsappConfig } from "./config";
import { interactiveFlow, type FlowMessage } from "./flow-message";
import type { TemplateMessage } from "./templates";

const TIMEOUT_MS = 10_000;

export type GraphSendResult =
  | { ok: true; wamid: string }
  /** `httpStatus` is null when the request never got an answer. */
  | { ok: false; httpStatus: number | null; code: number | null; title: string | null };

interface GraphResponse {
  messages?: { id?: string }[];
  error?: { code?: number; message?: string; error_data?: { details?: string } };
}

async function postMessage(config: WhatsappConfig, payload: object): Promise<Response | null> {
  try {
    return await fetch(`${config.graphBaseUrl}/${config.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

async function readSendResult(response: Response | null): Promise<GraphSendResult> {
  if (!response) return { ok: false, httpStatus: null, code: null, title: null };
  const body = (await response.json().catch(() => null)) as GraphResponse | null;
  const wamid = body?.messages?.[0]?.id;
  if (response.ok && wamid) return { ok: true, wamid };
  return {
    ok: false,
    // A 200 without a message ID is as unusable as no answer at all.
    httpStatus: response.ok ? null : response.status,
    code: body?.error?.code ?? null,
    title: body?.error?.error_data?.details ?? body?.error?.message ?? null,
  };
}

/** The whole seam to Meta. Plain HTTP against GRAPH_BASE_URL, so the simulator runs all of this (docs/adr/0002). */
export async function sendTemplateMessage(
  config: WhatsappConfig,
  message: { to: string; template: TemplateMessage; callbackData: string },
): Promise<GraphSendResult> {
  return readSendResult(
    await postMessage(config, {
      recipient_type: "individual",
      to: message.to,
      type: "template",
      biz_opaque_callback_data: message.callbackData,
      template: message.template,
    }),
  );
}

/** The Form as an interactive message, inside the service window. Tracked like a template, by its callback data. */
export async function sendFlowMessage(
  config: WhatsappConfig,
  message: { to: string; flow: FlowMessage; callbackData: string },
): Promise<GraphSendResult> {
  return readSendResult(
    await postMessage(config, {
      recipient_type: "individual",
      to: message.to,
      type: "interactive",
      biz_opaque_callback_data: message.callbackData,
      interactive: interactiveFlow(message.flow, config.flowId),
    }),
  );
}

/** A free-form text. Meta only delivers these inside the service window a person's own message opens. */
export async function sendTextMessage(
  config: WhatsappConfig,
  message: { to: string; body: string },
): Promise<GraphSendResult> {
  return readSendResult(
    await postMessage(config, {
      recipient_type: "individual",
      to: message.to,
      type: "text",
      text: { body: message.body },
    }),
  );
}

export async function markMessageRead(config: WhatsappConfig, messageId: string): Promise<boolean> {
  const response = await postMessage(config, { status: "read", message_id: messageId });
  return response?.ok ?? false;
}
