import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { LAST_TICK_FLAG, runTick } from "../src/jobs/tick";
import { resetDatabase } from "./helpers/db";

describe("runTick", () => {
  beforeEach(resetDatabase);

  it("records when it last ran", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    await runTick(now, []);
    await runTick(new Date(now.getTime() + 60_000), []);

    const [flag] = await db().select().from(schema.systemFlags).where(eq(schema.systemFlags.key, LAST_TICK_FLAG));
    expect(flag.value).toBe("2026-12-20T12:01:00.000Z");
  });

  it("keeps running the other sweeps when one fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const after = vi.fn(async () => {});
    await runTick(new Date(), [
      { name: "broken", run: async () => { throw new Error("boom"); } },
      { name: "after", run: after },
    ]);
    expect(after).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it("deletes traces older than 30 days, and only those", async () => {
    const now = new Date("2026-12-20T12:00:00Z");
    const daysAgo = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60_000);
    await db().insert(schema.flowTraces).values([
      { kind: "request", action: "old", occurredAt: new Date(daysAgo(30).getTime() - 1) },
      { kind: "request", action: "kept", occurredAt: daysAgo(30) },
      { kind: "meta_alert", action: "recent", occurredAt: daysAgo(1) },
    ]);

    await runTick(now);

    const left = await db().select({ action: schema.flowTraces.action }).from(schema.flowTraces);
    expect(left.map(({ action }) => action).sort()).toEqual(["kept", "recent"]);
  });
});
