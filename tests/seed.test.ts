import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { seedEvents } from "../scripts/lib/seed";
import { db, schema } from "../src/db";
import { unconfirmedAnswers } from "../src/domain/answers";
import { tally } from "../src/domain/tally";
import { loadTallySnapshot } from "../src/domain/tally-snapshot";
import { resetDatabase } from "./helpers/db";

describe("seedEvents", () => {
  beforeEach(resetDatabase);

  it("creates one Event in every stage", async () => {
    const seeded = await seedEvents(db());
    expect(seeded.draft.stage).toBe("draft");
    expect(seeded.collecting.stage).toBe("collecting");
    expect(seeded.closed.stage).toBe("closed");
    expect(seeded.drawn.stage).toBe("drawn");
  });

  it("gives a drawn Event a closed loop over everyone who ticked the chosen Variation", async () => {
    const { drawn } = await seedEvents(db());
    const pairs = await db().select().from(schema.drawAssignments).where(eq(schema.drawAssignments.eventId, drawn.id));
    expect(pairs).toHaveLength(3);
    expect(new Set(pairs.map((p) => p.receiverId)).size).toBe(3);
    expect(pairs.every((p) => p.giverId !== p.receiverId)).toBe(true);
  });

  it("agrees with the Tally about who's in the drawn Event", async () => {
    const { drawn } = await seedEvents(db());
    const [event] = await db().select().from(schema.events).where(eq(schema.events.id, drawn.id));
    const result = tally(
      await loadTallySnapshot(db(), {
        id: event.id,
        variationOverrideId: event.chosenVariationId,
        priceRangeOverrideId: event.chosenPriceRangeId,
      }),
    );
    const pairs = await db().select().from(schema.drawAssignments).where(eq(schema.drawAssignments.eventId, drawn.id));
    expect(pairs.map((p) => p.giverId).sort()).toEqual([...result.eligibleIds].sort());
  });

  it("shows delivery on the drawn Event without queuing anything to send", async () => {
    const { drawn } = await seedEvents(db());
    const rows = await db().select().from(schema.outboxMessages).where(eq(schema.outboxMessages.eventId, drawn.id));
    expect(rows.map((row) => row.kind).sort()).toEqual(["left_out", "result", "result", "result"]);
    expect(rows.every((row) => row.state === "sent")).toBe(true);
  });

  it("freezes the chosen options only on the drawn Event", async () => {
    await seedEvents(db());
    const events = await db().select().from(schema.events);
    const chosen = events.filter((e) => e.chosenVariationId !== null);
    expect(chosen.map((e) => e.stage)).toEqual(["drawn"]);
  });

  it("never draws on its own: a seeded deadline only closes the form for review", async () => {
    await seedEvents(db());
    const events = await db().select().from(schema.events);
    expect(events.filter((e) => e.autoDraw)).toEqual([]);
  });

  it("leaves the confirmation sweep nothing to send, as if every reply had arrived", async () => {
    await seedEvents(db());
    expect(await unconfirmedAnswers(new Date(), 100)).toEqual([]);
  });

  it("uses a phone range no real person has", async () => {
    await seedEvents(db());
    const people = await db().select().from(schema.people);
    expect(people.every((p) => p.phone.startsWith("554899000"))).toBe(true);
  });
});
