import { z } from "zod";

/** Only what we read. Meta adds fields over time, so everything else passes through untouched. */
const status = z.object({
  id: z.string(),
  status: z.string(),
  timestamp: z.string(),
  recipient_id: z.string().optional(),
  recipient_user_id: z.string().optional(),
  biz_opaque_callback_data: z.string().optional(),
  errors: z.array(z.object({ code: z.number(), title: z.string().optional() })).optional(),
});

const contact = z.object({
  wa_id: z.string().optional(),
  user_id: z.string().optional(),
  profile: z.object({ name: z.string().optional() }).optional(),
});

const message = z.looseObject({
  id: z.string(),
  from: z.string().optional(),
  from_user_id: z.string().optional(),
  /** Unix seconds, as a string. */
  timestamp: z.string().optional(),
  type: z.string(),
  text: z.looseObject({ body: z.string() }).optional(),
  interactive: z
    .looseObject({
      type: z.string(),
      nfm_reply: z.object({ response_json: z.string() }).optional(),
    })
    .optional(),
});

const change = z.object({
  field: z.string(),
  value: z.looseObject({
    metadata: z.object({ phone_number_id: z.string() }).optional(),
    statuses: z.array(status).optional(),
    messages: z.array(message).optional(),
    contacts: z.array(contact).optional(),
  }),
});

export const webhookPayload = z.object({
  entry: z.array(z.object({ changes: z.array(change) })).default([]),
});

export type WebhookPayload = z.infer<typeof webhookPayload>;
export type WebhookStatus = z.infer<typeof status>;
export type WebhookMessage = z.infer<typeof message>;
export type WebhookContact = z.infer<typeof contact>;
