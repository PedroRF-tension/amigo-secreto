import "server-only";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";
import { db, schema } from "@/db";
import { hashToken } from "../crypto";
import { isAdminKeyConfigured } from "./policy";

// Kept in sync with src/proxy.ts, which must not import server-only DB code.
export const ADMIN_COOKIE = "as_admin";
/** Long, so the admin isn't retyping a long key on a phone. */
export const ADMIN_TTL_MS = 30 * 24 * 60 * 60_000;

/** Without a long enough ADMIN_KEY the panel doesn't exist (404). */
export function adminEnabled(): boolean {
  return isAdminKeyConfigured(process.env.ADMIN_KEY);
}

/** Whether this request carries a live admin session. Deduplicated per request. */
export const hasAdminSession = cache(async (): Promise<boolean> => {
  if (!adminEnabled()) return false;
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  if (!token) return false;

  const { adminSessions } = schema;
  const [row] = await db()
    .select({ tokenHash: adminSessions.tokenHash })
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, hashToken(token)), gt(adminSessions.expiresAt, new Date())))
    .limit(1);
  return Boolean(row);
});
