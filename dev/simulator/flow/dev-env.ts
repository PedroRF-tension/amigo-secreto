/** Prints throwaway WhatsApp env for local work: npx tsx dev/simulator/flow/dev-env.ts >> .env.local */
import { generateKeyPairSync, randomBytes } from "node:crypto";

const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

console.log(`WHATSAPP_ACCESS_TOKEN=simulador
WHATSAPP_PHONE_NUMBER_ID=simulador
WHATSAPP_APP_SECRET=${randomBytes(24).toString("hex")}
WHATSAPP_WEBHOOK_VERIFY_TOKEN=${randomBytes(24).toString("hex")}
WHATSAPP_FLOW_ID=simulador
WHATSAPP_FLOW_PRIVATE_KEY_BASE64=${Buffer.from(privateKey).toString("base64")}`);
