import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { getEvent, listPriceRanges, listVariations } from "../src/domain/events/queries";
import { createEvent } from "../src/domain/events/setup";
import { resetDatabase } from "./helpers/db";

const NOW = new Date("2026-11-04T12:00:00Z");
const TOMORROW = new Date("2026-11-05T12:00:00Z");
const YESTERDAY = new Date("2026-11-03T12:00:00Z");

const titles = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);

const input = (overrides: Partial<Parameters<typeof createEvent>[0]> = {}) => ({
  name: "Natal da família",
  organizerName: "Pedro",
  variations: ["Amigo Secreto", "Inimigo Secreto"],
  priceRanges: ["Até R$ 50", "R$ 50 a R$ 100"],
  deadlineAt: null,
  autoDraw: false,
  ...overrides,
});

async function createdId(overrides: Parameters<typeof input>[0] = {}): Promise<string> {
  const result = await createEvent(input(overrides), NOW);
  if (!result.ok) throw new Error(result.error);
  return result.eventId;
}

async function eventCount() {
  return (await db().select().from(schema.events)).length;
}

describe("createEvent", () => {
  beforeEach(resetDatabase);

  it("creates a draft with its options in the order they were given", async () => {
    const id = await createdId({ deadlineAt: TOMORROW, autoDraw: true });

    const event = await getEvent(id);
    expect(event).toMatchObject({
      name: "Natal da família",
      organizerName: "Pedro",
      stage: "draft",
      deadlineAt: TOMORROW,
      autoDraw: true,
    });
    expect((await listVariations(id)).map((v) => v.label)).toEqual(["Amigo Secreto", "Inimigo Secreto"]);
    expect((await listPriceRanges(id)).map((p) => p.label)).toEqual(["Até R$ 50", "R$ 50 a R$ 100"]);
  });

  it("tidies stray spaces and line breaks, which can't go in a template parameter", async () => {
    const id = await createdId({ name: "  Natal \n da   família ", variations: ["  Amigo   Secreto "] });
    expect((await getEvent(id))?.name).toBe("Natal da família");
    expect((await listVariations(id))[0].label).toBe("Amigo Secreto");
  });

  it("accepts the limits exactly", async () => {
    const title = "x".repeat(30);
    const id = await createdId({
      variations: [title, ...titles("V", 19)],
      priceRanges: titles("P", 20),
    });
    expect(await listVariations(id)).toHaveLength(20);
    expect(await listPriceRanges(id)).toHaveLength(20);
  });

  it.each([
    ["no Variation", { variations: [] }],
    ["only blank Variations", { variations: ["   "] }],
    ["no Price Range", { priceRanges: [] }],
    ["a Variation title over 30 characters", { variations: ["x".repeat(31)] }],
    ["a Price Range title over 30 characters", { priceRanges: ["x".repeat(31)] }],
    ["a 21st Variation", { variations: titles("V", 21) }],
    ["a 21st Price Range", { priceRanges: titles("P", 21) }],
    ["two options with the same title", { variations: ["Amigo", "amigo "] }],
    ["auto-draw without a deadline", { autoDraw: true, deadlineAt: null }],
    ["a deadline in the past", { deadlineAt: YESTERDAY }],
    ["no Event name", { name: "  " }],
    ["no organizer name", { organizerName: "" }],
  ])("refuses %s and saves nothing", async (_why, overrides) => {
    const result = await createEvent(input(overrides), NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).not.toBe("");
    expect(await eventCount()).toBe(0);
  });
});
