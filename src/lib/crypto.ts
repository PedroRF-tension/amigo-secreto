import { createHash, randomBytes } from "node:crypto";

/** A random URL-safe token, used for admin sessions and Flow tokens. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Session tokens are stored only as this hash. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
