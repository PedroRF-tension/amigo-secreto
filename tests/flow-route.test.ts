import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openResponse, sealRequest, sign } from "../dev/simulator/flow/client";
import { POST } from "../src/app/api/whatsapp/flow/route";
import { resetDatabase } from "./helpers/db";
import { collectingEvent, readPerson, setStage } from "./helpers/flow-fixture";

const keys = () =>
  generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const { publicKey, privateKey } = keys();
const SECRET = "app-secret";

const ENV = {
  WHATSAPP_ACCESS_TOKEN: "token",
  WHATSAPP_PHONE_NUMBER_ID: "ours",
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify",
  WHATSAPP_FLOW_ID: "flow",
  WHATSAPP_FLOW_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64"),
};

const post = (body: string, signature: string | null = sign(body, SECRET)) =>
  POST(
    new NextRequest("http://localhost/api/whatsapp/flow", {
      method: "POST",
      body,
      headers: signature ? { "x-hub-signature-256": signature } : {},
    }),
  );

async function exchange(payload: unknown) {
  const sealed = sealRequest(payload, publicKey);
  const response = await post(JSON.stringify(sealed.body));
  const text = await response.text();
  return { response, text, opened: () => openResponse(text, sealed.aesKey, sealed.iv) };
}

describe("POST /api/whatsapp/flow", () => {
  beforeEach(async () => {
    await resetDatabase();
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("answers the health check, encrypted, as plain-text Base64", async () => {
    const { response, text, opened } = await exchange({ version: "3.0", action: "ping" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(text).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(opened()).toEqual({ data: { status: "active" } });
  });

  describe("signature", () => {
    const body = () => JSON.stringify(sealRequest({ action: "ping" }, publicKey).body);

    it("returns 432 for a bad signature", async () => {
      expect((await post(body(), "sha256=00")).status).toBe(432);
    });

    it("returns 432 for a missing signature", async () => {
      expect((await post(body(), null)).status).toBe(432);
    });

    it("returns 432 for a signature made with another secret", async () => {
      const raw = body();
      expect((await post(raw, sign(raw, "other"))).status).toBe(432);
    });

    it("fails closed when the secret is unset, even for a request signed with an empty secret", async () => {
      vi.stubEnv("WHATSAPP_APP_SECRET", "");
      const raw = body();
      expect((await post(raw, sign(raw, ""))).status).toBe(432);
    });

    it("checks the signature before trying to decrypt", async () => {
      expect((await post("not json", "sha256=00")).status).toBe(432);
    });
  });

  describe("decryption", () => {
    it("returns 421 for another key pair, so WhatsApp refetches the public key", async () => {
      const sealed = sealRequest({ action: "ping" }, keys().publicKey);
      expect((await post(JSON.stringify(sealed.body))).status).toBe(421);
    });

    it("returns 421 for a tampered body", async () => {
      const { body } = sealRequest({ action: "ping" }, publicKey);
      const bytes = Buffer.from(body.encrypted_flow_data, "base64");
      bytes[0] ^= 0xff;
      const raw = JSON.stringify({ ...body, encrypted_flow_data: bytes.toString("base64") });
      expect((await post(raw)).status).toBe(421);
    });

    it("returns 421 for a signed body that isn't JSON or lacks the fields", async () => {
      expect((await post("not json")).status).toBe(421);
      expect((await post("{}")).status).toBe(421);
    });
  });

  it("returns 400 for an action it doesn't know, and commits nothing", async () => {
    const { person } = await collectingEvent();
    const { response } = await exchange({ action: "BACK", flow_token: person.flowToken });
    expect(response.status).toBe(400);
    expect((await readPerson(person.id)).openedAt).toBeNull();
  });

  describe("never returns 427, which would disable the button and break reopening", () => {
    it.each([
      ["closed", async (eventId: string) => setStage(eventId, "closed")],
      ["drawn", async (eventId: string) => setStage(eventId, "drawn")],
    ])("shows an open INIT on a %s Event the entry notice", async (_name, close) => {
      const { event, person } = await collectingEvent();
      await close(event.id);
      const { response, opened } = await exchange({ action: "INIT", flow_token: person.flowToken });
      expect(response.status).toBe(200);
      expect(opened()).toMatchObject({ screen: "ENTRY_NOTICE" });
    });

    it("shows someone who already answered the mid-flow notice before the final step", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const final = {
        action: "data_exchange",
        screen: "OBSERVATION",
        flow_token: person.flowToken,
        data: { name: "Ana", ticks: [variations[0].id], price_range: priceRanges[0].id },
      };
      expect((await exchange(final)).opened()).toMatchObject({ screen: "SUCCESS" });

      const { response, opened } = await exchange({ ...final, screen: "VARIATIONS" });
      expect(response.status).toBe(200);
      expect(opened()).toMatchObject({ screen: "NOTICE" });
    });

    it("completes a retried final submit, so the Flow closes and nfm_reply can arrive", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const final = {
        action: "data_exchange",
        screen: "OBSERVATION",
        flow_token: person.flowToken,
        data: { name: "Ana", ticks: [variations[0].id], price_range: priceRanges[0].id },
      };
      const first = (await exchange(final)).opened();
      const saved = await readPerson(person.id);

      const { response, opened } = await exchange({ ...final, data: { ...final.data, name: "Outro nome" } });
      expect(response.status).toBe(200);
      expect(opened()).toEqual(first);
      expect(await readPerson(person.id)).toEqual(saved);
    });

    it("shows an unknown token a notice too", async () => {
      const { response, opened } = await exchange({ action: "INIT", flow_token: "flows-builder-1" });
      expect(response.status).toBe(200);
      expect(opened()).toMatchObject({ screen: "ENTRY_NOTICE" });
    });
  });
});
