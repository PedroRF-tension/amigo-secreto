import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../src/app/api/whatsapp/webhook/route";
import { handleInbound } from "../src/whatsapp/webhook/handle-inbound";
import { handleStatus } from "../src/whatsapp/webhook/handle-status";

vi.mock("../src/whatsapp/webhook/handle-status", () => ({ handleStatus: vi.fn(async () => {}) }));
vi.mock("../src/whatsapp/webhook/handle-inbound", () => ({ handleInbound: vi.fn(async () => {}) }));

const URL_BASE = "http://localhost/api/whatsapp/webhook";
const ENV = {
  WHATSAPP_ACCESS_TOKEN: "token",
  WHATSAPP_PHONE_NUMBER_ID: "ours",
  WHATSAPP_APP_SECRET: "secret",
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify",
  WHATSAPP_FLOW_ID: "flow",
  WHATSAPP_FLOW_PRIVATE_KEY_BASE64: "a2V5",
};

const post = (body: string, signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`) =>
  POST(
    new NextRequest(URL_BASE, { method: "POST", body, headers: { "x-hub-signature-256": signature } }),
  );

const payload = (phoneNumberId: string) =>
  JSON.stringify({
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: phoneNumberId },
              statuses: [{ id: "wamid.1", status: "read", timestamp: "1" }],
              messages: [{ id: "wamid.2", type: "interactive", some_new_meta_field: true }],
              contacts: [{ wa_id: "55" }],
            },
          },
        ],
      },
    ],
  });

describe("WhatsApp webhook route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("dispatches statuses and messages on our phone number", async () => {
    const response = await post(payload("ours"));
    expect(response.status).toBe(200);
    expect(handleStatus).toHaveBeenCalledOnce();
    expect(handleInbound).toHaveBeenCalledOnce();
  });

  it("ignores events for another phone number on the same WABA", async () => {
    const response = await post(payload("someone-else"));
    expect(response.status).toBe(200);
    expect(handleStatus).not.toHaveBeenCalled();
  });

  it("rejects a bad signature without reading the body", async () => {
    const response = await post(payload("ours"), "sha256=00");
    expect(response.status).toBe(401);
    expect(handleStatus).not.toHaveBeenCalled();
  });

  it("fails closed when WhatsApp isn't configured", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    expect((await post(payload("ours"))).status).toBe(401);
  });

  it("answers Meta's subscription check only with the verify token", async () => {
    const check = (token: string) =>
      GET(new NextRequest(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=abc`));
    const good = await check("verify");
    expect(good.status).toBe(200);
    expect(await good.text()).toBe("abc");
    expect((await check("wrong")).status).toBe(403);
  });
});
