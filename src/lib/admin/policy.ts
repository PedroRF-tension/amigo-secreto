import { createHash, timingSafeEqual } from "node:crypto";

export const ADMIN_KEY_MIN_LENGTH = 32;

/** The panel only exists when a long enough ADMIN_KEY is configured. */
export function isAdminKeyConfigured(key: string | undefined): key is string {
  return typeof key === "string" && key.length >= ADMIN_KEY_MIN_LENGTH;
}

/** Constant-time check of a typed key; comparing digests also hides the key's length. */
export function adminKeyMatches(typed: string, key: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(typed), digest(key));
}
