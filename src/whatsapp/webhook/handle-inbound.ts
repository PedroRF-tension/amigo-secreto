import { captureFlowIdentity } from "@/domain/answers";
import { recordFlowTrace } from "../traces";
import { acknowledgeFlowReply } from "./acknowledge";
import { handleJoinMessage } from "./handle-join";
import type { WebhookContact, WebhookMessage } from "./payload";

function flowTokenOf(responseJson: string): string | null {
  try {
    const reply: unknown = JSON.parse(responseJson);
    const token = (reply as { flow_token?: unknown } | null)?.flow_token;
    return typeof token === "string" ? token : null;
  } catch {
    return null;
  }
}

function contactOf(message: WebhookMessage, contacts: WebhookContact[]): WebhookContact | undefined {
  return (
    contacts.find((c) => (c.wa_id && c.wa_id === message.from) || (c.user_id && c.user_id === message.from_user_id)) ??
    (contacts.length === 1 ? contacts[0] : undefined)
  );
}

/**
 * A text may be someone joining through a Join link. A Flow reply captures identity and is acknowledged, and
 * never changes answer state (docs/adr/0003). Anything else is ignored.
 */
export async function handleInbound(message: WebhookMessage, contacts: WebhookContact[]): Promise<void> {
  if (message.type === "text") return handleJoinMessage(message, contactOf(message, contacts));

  const reply = message.interactive?.type === "nfm_reply" ? message.interactive.nfm_reply : undefined;
  if (message.type !== "interactive" || !reply) return;

  const token = flowTokenOf(reply.response_json);
  recordFlowTrace({ kind: "reply", action: "nfm_reply", flowToken: token ?? undefined });
  if (!token) return;

  const contact = contactOf(message, contacts);

  try {
    await captureFlowIdentity(token, {
      waId: contact?.wa_id ?? message.from,
      businessScopedId: contact?.user_id ?? message.from_user_id,
      profileName: contact?.profile?.name,
    });
  } catch {
    // Still a 5xx, so Meta retries. But Drizzle's message spells out the profile name, which would reach the logs.
    throw new Error("Could not capture the identity from a Flow reply");
  }

  await acknowledgeFlowReply(message.id, token);
}
