import "server-only";
import { lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";

export const LIMITS = {
  adminUnlockPerIp: { limit: 5, windowMs: 15 * 60_000 },
} as const;

export interface RateLimitResult {
  ok: boolean;
  retryAfterMs: number;
}

/** Fixed-window counter in Postgres. Counts the attempt and says whether it is allowed. */
export async function hitRateLimit(
  key: string,
  { limit, windowMs }: { limit: number; windowMs: number },
): Promise<RateLimitResult> {
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
  const { rateLimits } = schema;

  const [row] = await db()
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });

  if (Math.random() < 0.02) {
    void db()
      .delete(rateLimits)
      .where(lt(rateLimits.windowStart, new Date(now - 24 * 60 * 60_000)))
      .catch(() => {});
  }

  return { ok: row.count <= limit, retryAfterMs: windowStart.getTime() + windowMs - now };
}

export function formatRetry(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  return minutes <= 1 ? "1 minuto" : `${minutes} minutos`;
}
