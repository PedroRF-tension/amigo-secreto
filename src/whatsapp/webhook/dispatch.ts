import type { WhatsappConfig } from "../config";
import { handleFlowEvent } from "./handle-flow-event";
import { handleInbound } from "./handle-inbound";
import { handleStatus } from "./handle-status";
import type { WebhookPayload } from "./payload";

/**
 * Hands each event to its handler. Every subscribed app receives every event on a WABA, so anything
 * for another phone number or Flow is ignored.
 */
export async function dispatchWebhook(
  payload: WebhookPayload,
  { phoneNumberId, flowId }: Pick<WhatsappConfig, "phoneNumberId" | "flowId">,
): Promise<void> {
  for (const entry of payload.entry) {
    for (const { field, value } of entry.changes) {
      if (field === "flows") handleFlowEvent(value, flowId);
      if (field !== "messages" || value.metadata?.phone_number_id !== phoneNumberId) continue;
      for (const status of value.statuses ?? []) await handleStatus(status);
      for (const message of value.messages ?? []) await handleInbound(message, value.contacts ?? []);
    }
  }
}
