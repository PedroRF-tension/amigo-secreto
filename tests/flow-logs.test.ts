import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealRequest, sign } from "../dev/simulator/flow/client";
import { POST } from "../src/app/api/whatsapp/flow/route";
import { handleInbound } from "../src/whatsapp/webhook/handle-inbound";

/** Drizzle's error message spells out the query's parameters, which include what a person typed. */
const leaky = () =>
  Object.assign(new Error("Failed query: update people\nparams: Ana Souza,Alergia a amendoim"), {
    cause: { code: "23503" },
  });

vi.mock("../src/domain/answers", async (original) => ({
  ...(await original<typeof import("../src/domain/answers")>()),
  lockFlowState: vi.fn(async () => {
    throw leaky();
  }),
  captureFlowIdentity: vi.fn(async () => {
    throw leaky();
  }),
}));

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

describe("no names or observations in logs when the database fails", () => {
  beforeEach(() => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "ours");
    vi.stubEnv("WHATSAPP_APP_SECRET", "secret");
    vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "verify");
    vi.stubEnv("WHATSAPP_FLOW_ID", "flow");
    vi.stubEnv("WHATSAPP_FLOW_PRIVATE_KEY_BASE64", Buffer.from(privateKey).toString("base64"));
  });
  afterEach(() => vi.unstubAllEnvs());

  it("the Flow endpoint answers 500 and logs only the error's name and code", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const raw = JSON.stringify(
      sealRequest(
        { action: "data_exchange", screen: "OBSERVATION", flow_token: "t", data: { name: "Ana Souza" } },
        publicKey,
      ).body,
    );
    const response = await POST(
      new NextRequest("http://localhost/api/whatsapp/flow", {
        method: "POST",
        body: raw,
        headers: { "x-hub-signature-256": sign(raw, "secret") },
      }),
    );

    expect(response.status).toBe(500);
    const logged = error.mock.calls.flat().map(String).join(" ");
    expect(logged).toContain("23503");
    expect(logged).not.toContain("Ana Souza");
    expect(logged).not.toContain("params");
    error.mockRestore();
  });

  it("the webhook still fails, so Meta retries, but the error it throws carries no profile name", async () => {
    const message = {
      id: "wamid.1",
      type: "interactive",
      interactive: { type: "nfm_reply", nfm_reply: { response_json: '{"flow_token":"t"}' } },
    };
    const failure = await handleInbound(message, [{ wa_id: "55", profile: { name: "Ana Souza" } }]).catch((e) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure.message)).not.toContain("Ana Souza");
    expect(String(failure.message)).not.toContain("params");
    expect(failure.cause).toBeUndefined();
  });
});
