import { z } from "zod";
import { recordFlowTrace, traceLabel } from "../traces";

/** A number Meta stops sending, or sends as something else, shouldn't cost us the alert. */
const metric = z.number().optional().catch(undefined);

/**
 * A `flows` event, with only the fields Meta's guide shows:
 * https://developers.facebook.com/docs/whatsapp/flows/guides/receiveflowresponse
 * Anything else is dropped here, including `message`, because that one is free text.
 */
const flowEvent = z.object({
  event: z.string(),
  flow_id: z.string(),
  alert_state: z.string().optional(),
  new_status: z.string().optional(),
  p50_latency: metric,
  p90_latency: metric,
  requests_count: metric,
  error_rate: metric,
  availability: metric,
  threshold: metric,
  errors: z
    .array(z.object({ error_type: z.string().transform(traceLabel), error_rate: metric, error_count: metric }))
    .optional()
    .catch(undefined),
});

/** Records Meta's alerts about our Flow. Every subscribed app gets every Flow on a WABA, so others are ignored. */
export function handleFlowEvent(value: unknown, flowId: string): void {
  const parsed = flowEvent.safeParse(value);
  if (!parsed.success) {
    console.warn("[whatsapp] a flows event had no event or flow_id");
    return;
  }

  const { event, flow_id, alert_state, new_status, ...metrics } = parsed.data;
  if (flow_id !== flowId) return;
  recordFlowTrace({ kind: "meta_alert", action: event, outcome: alert_state ?? new_status, metrics });
}
