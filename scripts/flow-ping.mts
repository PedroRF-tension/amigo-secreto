/**
 * Sends a signed, encrypted `ping` to the deployed Flow endpoint, the way Meta's health check does.
 * Usage: npx tsx --env-file=.env.meta scripts/flow-ping.mts [base-url]
 */
import { createPublicKey } from "node:crypto";
import { openResponse, sealRequest, sign } from "../dev/simulator/flow/client";

const base = process.argv[2] ?? "https://amigosecreto.tension.cloud";
const { WHATSAPP_APP_SECRET: secret, WHATSAPP_FLOW_PRIVATE_KEY_BASE64: key } = process.env;
if (!secret || !key) throw new Error("Needs WHATSAPP_APP_SECRET and WHATSAPP_FLOW_PRIVATE_KEY_BASE64");

const publicKey = createPublicKey(Buffer.from(key, "base64").toString("utf-8")).export({ type: "spki", format: "pem" }).toString();
const sealed = sealRequest({ version: "3.0", action: "ping" }, publicKey);
const raw = JSON.stringify(sealed.body);

const started = Date.now();
const response = await fetch(`${base}/api/whatsapp/flow`, {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-hub-signature-256": sign(raw, secret) },
  body: raw,
});
const elapsed = Date.now() - started;
if (!response.ok) {
  console.error(`ping failed: HTTP ${response.status} in ${elapsed} ms`);
  process.exit(1);
}
console.log(`ping ok in ${elapsed} ms:`, JSON.stringify(openResponse(await response.text(), sealed.aesKey, sealed.iv)));

const unsigned = await fetch(`${base}/api/whatsapp/flow`, { method: "POST", body: raw });
console.log(`unsigned request: HTTP ${unsigned.status} (expected 432)`);
