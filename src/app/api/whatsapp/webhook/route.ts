import { NextResponse, type NextRequest } from "next/server";
import { whatsappConfig } from "@/whatsapp/config";
import { isValidSignature } from "@/whatsapp/signature";
import { dispatchWebhook } from "@/whatsapp/webhook/dispatch";
import { webhookPayload } from "@/whatsapp/webhook/payload";

/** Meta's subscription check. */
export async function GET(request: NextRequest) {
  const config = whatsappConfig();
  const params = request.nextUrl.searchParams;
  const ok =
    config &&
    params.get("hub.mode") === "subscribe" &&
    params.get("hub.verify_token") === config.webhookVerifyToken;
  if (!ok) return new NextResponse(null, { status: 403 });
  return new NextResponse(params.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain" } });
}

/** A 5xx makes Meta retry for up to 7 days, which is fine because handlers are idempotent. */
export async function POST(request: NextRequest) {
  const raw = Buffer.from(await request.arrayBuffer());
  const config = whatsappConfig();
  if (!config || !isValidSignature(raw, request.headers.get("x-hub-signature-256"), config.appSecret)) {
    return new NextResponse(null, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw.toString("utf-8"));
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  const payload = webhookPayload.safeParse(body);
  if (!payload.success) return new NextResponse(null, { status: 400 });

  await dispatchWebhook(payload.data, config);
  return new NextResponse(null, { status: 200 });
}
