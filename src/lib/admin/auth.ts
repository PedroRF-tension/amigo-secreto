import "server-only";
import { eq, lt } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { db, schema } from "@/db";
import { generateToken, hashToken } from "../crypto";
import { formatRetry, hitRateLimit, LIMITS } from "../rate-limit";
import { adminKeyMatches, isAdminKeyConfigured } from "./policy";
import { ADMIN_COOKIE, ADMIN_TTL_MS, adminEnabled, hasAdminSession } from "./session";

const { adminSessions } = schema;

function cookieOptions(maxAgeMs: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: Math.floor(maxAgeMs / 1000),
  };
}

async function clientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  return h.get("x-real-ip") ?? forwarded?.at(-1) ?? "unknown";
}

/** Checks the typed key and starts a session. */
export async function unlockAdmin(typed: string): Promise<{ error?: string }> {
  const key = process.env.ADMIN_KEY;
  if (!isAdminKeyConfigured(key)) return { error: "Área indisponível." };

  const limit = await hitRateLimit(`admin:ip:${await clientIp()}`, LIMITS.adminUnlockPerIp);
  if (!limit.ok) return { error: `Muitas tentativas. Tente novamente em ${formatRetry(limit.retryAfterMs)}.` };
  if (!adminKeyMatches(typed, key)) return { error: "Chave incorreta." };

  const token = generateToken();
  await db().delete(adminSessions).where(lt(adminSessions.expiresAt, new Date()));
  await db()
    .insert(adminSessions)
    .values({ tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ADMIN_TTL_MS) });
  (await cookies()).set(ADMIN_COOKIE, token, cookieOptions(ADMIN_TTL_MS));
  return {};
}

export async function lockAdmin(): Promise<void> {
  const store = await cookies();
  const token = store.get(ADMIN_COOKIE)?.value;
  if (token) await db().delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(token)));
  store.delete(ADMIN_COOKIE);
}

/** For panel pages and server actions: 404 without a key, the key form without a session. */
export async function requireAdmin(): Promise<void> {
  // ADMIN_KEY only exists at runtime. Without this, the build prerenders the 404 and keeps serving it.
  await connection();
  if (!adminEnabled()) notFound();
  if (!(await hasAdminSession())) redirect("/entrar");
}
