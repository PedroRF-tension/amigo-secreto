import { eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db, schema } from "@/db";
import { LAST_TICK_FLAG } from "@/jobs/tick";

const noStore = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    await db().execute(sql`select 1`);
    const [tick] = await db()
      .select({ value: schema.systemFlags.value })
      .from(schema.systemFlags)
      .where(eq(schema.systemFlags.key, LAST_TICK_FLAG));
    return NextResponse.json({ ok: true, lastTickAt: tick?.value ?? null }, { headers: noStore });
  } catch {
    return NextResponse.json({ ok: false }, { status: 503, headers: noStore });
  }
}
