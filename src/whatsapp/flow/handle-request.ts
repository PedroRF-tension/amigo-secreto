import { z } from "zod";
import { db } from "@/db";
import { applyFlowCommit, lockFlowState } from "@/domain/answers";
import { flowStep, type FlowAction, type FlowPayload, type FlowResponse } from "./step";

/** Only what we read. INIT may leave `screen` and `data` out, and Meta adds fields such as flow_token_signature. */
export const flowRequest = z.looseObject({
  action: z.enum(["ping", "INIT", "data_exchange"]),
  screen: z.string().nullish().transform((v) => v ?? undefined),
  data: z.record(z.string(), z.unknown()).nullish().transform((v) => v ?? undefined),
  flow_token: z.string().nullish().transform((v) => v ?? undefined),
});

export type FlowRequest = FlowPayload & { action: FlowAction };

/** How long the slow parts of a request took, in ms. Filled in as they happen, so a failure keeps what it got to. */
export interface FlowTimings {
  lockMs?: number;
  commitMs?: number;
}

/** Runs one decrypted request. Every step with a token holds the Event lock, so state can't move under it. */
export async function handleFlowRequest(
  request: FlowRequest,
  now = new Date(),
  timings: FlowTimings = {},
): Promise<FlowResponse> {
  const { action, flow_token: token } = request;

  // Only the error code: the message and the rest of the payload can carry what a person typed.
  if (request.data?.error) console.warn("[flow] client error:", String(request.data.error), "on", request.screen);

  if (action === "ping" || !token) return flowStep(null, action, request).response;

  let commitStartedAt = 0;
  try {
    return await db().transaction(async (tx) => {
      const locked = await lockFlowState(tx, token);
      timings.lockMs = locked?.lockMs;
      const { response, commit } = flowStep(locked?.state ?? null, action, request);
      if (commit && locked) {
        commitStartedAt = performance.now();
        await applyFlowCommit(tx, locked.personId, commit, now);
      }
      return response;
    });
  } finally {
    // Measured out here because Postgres' COMMIT, which can be the slow part, runs after the callback returns.
    if (commitStartedAt) timings.commitMs = Math.round(performance.now() - commitStartedAt);
  }
}
