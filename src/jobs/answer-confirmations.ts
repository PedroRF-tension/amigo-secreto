import { claimAnswerConfirmation, unconfirmedAnswers } from "@/domain/answers";
import { whatsappConfig } from "@/whatsapp/config";
import { sendTemplateMessage } from "@/whatsapp/graph-client";
import { getMessagingPause } from "@/whatsapp/pause";
import { templateMessage } from "@/whatsapp/templates";
import type { Sweep } from "./tick";

/** A reply normally arrives within seconds, and it would confirm the Answer itself. */
const REPLY_GRACE_MS = 5 * 60_000;
const BATCH = 50;

/** Not an outbox row's ID, so the statuses this message gets back can't be taken for one's. */
const CALLBACK_DATA = "answer_confirmation";

/**
 * Confirms an Answer whose `nfm_reply` never came, because the phone timed out before the Flow could close.
 * A template, since without that reply no service window is open. The claim means a late reply can't send a
 * second message, and also that this is each person's only attempt, like the reply's own confirmation. So it
 * stops at the first failure: if every send is failing, it costs one person per tick rather than all of them.
 */
export const answerConfirmationSweep: Sweep = {
  name: "answer-confirmations",
  async run(now) {
    const config = whatsappConfig();
    if (!config || (await getMessagingPause())) return;

    for (const flowToken of await unconfirmedAnswers(new Date(now.getTime() - REPLY_GRACE_MS), BATCH)) {
      try {
        const claim = await claimAnswerConfirmation(flowToken, now);
        if (!claim) continue;
        const sent = await sendTemplateMessage(config, {
          to: claim.phone,
          template: templateMessage("amigo_secreto_recebida", { evento: claim.eventName }),
          callbackData: CALLBACK_DATA,
        });
        if (!sent.ok) {
          console.error("[whatsapp] confirmation not sent:", sent.httpStatus, sent.code);
          return;
        }
      } catch (error) {
        // Never the message: Drizzle's spells out the query's parameters, here the flow token and the phone.
        const { name, cause } = error as Error & { cause?: { code?: string } };
        console.error("[whatsapp] confirming an Answer failed:", name, cause?.code ?? "");
        return;
      }
    }
  },
};
