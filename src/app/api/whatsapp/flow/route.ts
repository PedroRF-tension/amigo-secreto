import { NextResponse, type NextRequest } from "next/server";
import { whatsappConfig } from "@/whatsapp/config";
import { decryptFlowRequest, encryptFlowResponse, type DecryptedFlowRequest } from "@/whatsapp/flow/crypto";
import { flowRequest, handleFlowRequest } from "@/whatsapp/flow/handle-request";
import { isValidSignature } from "@/whatsapp/signature";
import { traceFlowRequest, type SeenFlowRequest } from "@/whatsapp/traces";

/** Meta's codes: 432 for a bad signature, 421 to make the client refetch the public key and retry. */
const BAD_SIGNATURE = 432;
const CANT_DECRYPT = 421;

export async function POST(request: NextRequest) {
  const startedAt = performance.now();
  const seen: SeenFlowRequest = {};
  const response = await respond(request, seen);
  traceFlowRequest(seen, {
    status: response.status,
    totalMs: Math.round(performance.now() - startedAt),
    clientDisconnected: request.signal.aborted,
  });
  return response;
}

/** Closed or answered forms get our ENTRY_NOTICE and NOTICE screens, never HTTP 427 (docs/adr/0003). */
async function respond(request: NextRequest, seen: SeenFlowRequest): Promise<NextResponse> {
  const raw = Buffer.from(await request.arrayBuffer());
  const config = whatsappConfig();
  if (!config || !isValidSignature(raw, request.headers.get("x-hub-signature-256"), config.appSecret)) {
    return new NextResponse(null, { status: BAD_SIGNATURE });
  }
  seen.signed = true;

  let decrypted: DecryptedFlowRequest;
  try {
    decrypted = decryptFlowRequest(JSON.parse(raw.toString("utf-8")), config.flowPrivateKeyPem);
  } catch {
    return new NextResponse(null, { status: CANT_DECRYPT });
  }

  // Read before validating, so a request we refuse still says what it was and whose.
  const body = (decrypted.body ?? {}) as Record<string, unknown>;
  seen.action = body.action;
  seen.screen = body.screen;
  if (typeof body.flow_token === "string") seen.flowToken = body.flow_token;

  const parsed = flowRequest.safeParse(decrypted.body);
  if (!parsed.success) return new NextResponse(null, { status: 400 });
  seen.clientError = parsed.data.data?.error;

  try {
    const response = await handleFlowRequest(parsed.data, undefined, seen);
    if ("screen" in response) seen.answeredScreen = response.screen;
    return new NextResponse(encryptFlowResponse(response, decrypted.aesKey, decrypted.iv), {
      headers: { "Content-Type": "text/plain" },
    });
  } catch (error) {
    // Never the message: Drizzle's spells out the query's parameters, which include what the person typed.
    const { name, cause } = error as Error & { cause?: { code?: string } };
    console.error("[flow] request failed:", name, cause?.code ?? "");
    return new NextResponse(null, { status: 500 });
  }
}
