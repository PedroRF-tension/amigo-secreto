import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isValidSignature } from "./signature";

const SECRET = "app-secret";
const sign = (body: Buffer | string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("isValidSignature", () => {
  it("accepts a signature made with the app secret", () => {
    expect(isValidSignature("{}", sign("{}"), SECRET)).toBe(true);
  });

  it("hashes raw bytes, so accents and escapes must match exactly", () => {
    const raw = Buffer.from('{"nome":"João"}', "utf-8");
    expect(isValidSignature(raw, sign(raw), SECRET)).toBe(true);
    expect(isValidSignature('{"nome":"Jo\\u00e3o"}', sign(raw), SECRET)).toBe(false);
  });

  it("rejects a changed body or another secret", () => {
    expect(isValidSignature("{changed}", sign("{}"), SECRET)).toBe(false);
    expect(isValidSignature("{}", sign("{}", "other"), SECRET)).toBe(false);
  });

  it("fails closed instead of throwing", () => {
    expect(isValidSignature("{}", sign("{}"), undefined)).toBe(false);
    expect(isValidSignature("{}", sign("{}"), "")).toBe(false);
    expect(isValidSignature("{}", null, SECRET)).toBe(false);
    expect(isValidSignature("{}", "sha256=abc", SECRET)).toBe(false);
    expect(isValidSignature("{}", "md5=abc", SECRET)).toBe(false);
  });
});
