import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Checks Meta's X-Hub-Signature-256 over the raw request bytes, for both the webhook and the Flow
 * endpoint. Fails closed: no secret, no header or a malformed header are all invalid, never a throw.
 */
export function isValidSignature(
  rawBody: Buffer | string,
  header: string | null | undefined,
  appSecret: string | undefined,
): boolean {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
