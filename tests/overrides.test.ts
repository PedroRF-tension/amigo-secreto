import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { closeEvent, reopenEvent } from "../src/domain/close";
import { setPersonOverride, setWinnerOverride } from "../src/domain/overrides";
import { tally } from "../src/domain/tally";
import { loadTallySnapshot } from "../src/domain/tally-snapshot";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, reloadEvent, reloadPerson } from "./helpers/event-fixtures";

const { priceRanges, variationVotes, variations } = schema;

async function addVariation(eventId: string, label: string, position: number) {
  const [row] = await db().insert(variations).values({ eventId, label, position }).returning();
  return row;
}

async function addPriceRange(eventId: string, label: string, position: number) {
  const [row] = await db().insert(priceRanges).values({ eventId, label, position }).returning();
  return row;
}

async function voter(eventId: string, ticks: string[], priceVoteId: string | null = null) {
  const person = await addPerson(eventId, { answerStatus: "participating", fullName: "Quem votou", priceVoteId });
  if (ticks.length) {
    await db().insert(variationVotes).values(ticks.map((variationId) => ({ personId: person.id, variationId })));
  }
  return person;
}

async function currentTally(eventId: string) {
  return tally(await loadTallySnapshot(db(), await reloadEvent(eventId)));
}

describe("setPersonOverride", () => {
  beforeEach(resetDatabase);

  it("filters an excluded person's votes without deleting them, so undoing restores them", async () => {
    const event = await createEvent({ stage: "closed" });
    const inimigo = await addVariation(event.id, "Inimigo Secreto", 0);
    const amigolate = await addVariation(event.id, "Amigolate", 1);
    const barato = await addPriceRange(event.id, "Até R$ 50", 0);
    const ana = await voter(event.id, [inimigo.id], barato.id);
    await voter(event.id, [amigolate.id]);
    await voter(event.id, [inimigo.id]);

    expect(await setPersonOverride(event.id, ana.id, "exclude")).toEqual({ ok: true });
    const excluded = await currentTally(event.id);
    expect(excluded.variation.tied).toEqual([inimigo.id, amigolate.id]);
    expect(excluded.eligibleIds).not.toContain(ana.id);
    expect((await reloadPerson(ana.id)).priceVoteId).toBe(barato.id);

    expect(await setPersonOverride(event.id, ana.id, null)).toEqual({ ok: true });
    const undone = await currentTally(event.id);
    expect(undone.variation.winnerId).toBe(inimigo.id);
    expect(undone.eligibleIds).toContain(ana.id);
    expect(undone.priceRange.winnerId).toBe(barato.id);
  });

  it("asks for a name when including someone we can't name", async () => {
    const event = await createEvent({ stage: "closed" });
    const nameless = await addPerson(event.id);

    expect(await setPersonOverride(event.id, nameless.id, "include")).toEqual({ ok: false, code: "name_required" });
    expect(await setPersonOverride(event.id, nameless.id, "include", { name: "   " })).toEqual({
      ok: false,
      code: "name_required",
    });

    expect((await reloadPerson(nameless.id)).override).toBeNull();
  });

  it("stores the typed name and forces them in", async () => {
    const event = await createEvent({ stage: "closed" });
    const nameless = await addPerson(event.id);

    expect(await setPersonOverride(event.id, nameless.id, "include", { name: "  Zé   da Silva " })).toEqual({ ok: true });

    const after = await reloadPerson(nameless.id);
    expect(after.override).toBe("include");
    expect(after.nameOverride).toBe("Zé da Silva");
    expect((await currentTally(event.id)).eligibleIds).toEqual([nameless.id]);
  });

  it("asks for a name even with a panel name, because whoever draws them would receive that nickname", async () => {
    const event = await createEvent({ stage: "closed" });
    const nicknamed = await addPerson(event.id, { panelName: "Tia Marta" });

    expect(await setPersonOverride(event.id, nicknamed.id, "include")).toEqual({ ok: false, code: "name_required" });

    const after = await reloadPerson(nicknamed.id);
    expect(after.override).toBeNull();
    expect(after.nameOverride).toBeNull();
  });

  it("stores the name typed for someone with a panel name, and leaves the panel name alone", async () => {
    const event = await createEvent({ stage: "closed" });
    const nicknamed = await addPerson(event.id, { panelName: "Tia Marta" });

    expect(await setPersonOverride(event.id, nicknamed.id, "include", { name: "Marta Souza" })).toEqual({ ok: true });

    const after = await reloadPerson(nicknamed.id);
    expect(after.override).toBe("include");
    expect(after.nameOverride).toBe("Marta Souza");
    expect(after.panelName).toBe("Tia Marta");
  });

  it.each([
    ["their own answer", { fullName: "Marta Souza", answerStatus: "participating" as const }, null],
    ["a correction", { nameOverride: "Marta Souza", panelName: "Tia Marta" }, "Marta Souza"],
  ])("doesn't ask for a name it has from %s, nor replace it", async (_source, values, nameOverride) => {
    const event = await createEvent({ stage: "closed" });
    const named = await addPerson(event.id, values);

    expect(await setPersonOverride(event.id, named.id, "include")).toEqual({ ok: true });
    expect(await setPersonOverride(event.id, named.id, "include", { name: "Outro" })).toEqual({ ok: true });

    const after = await reloadPerson(named.id);
    expect(after.override).toBe("include");
    expect(after.nameOverride).toBe(nameOverride);
  });

  it("keeps a typed name when the include is undone", async () => {
    const event = await createEvent({ stage: "closed" });
    const nameless = await addPerson(event.id);
    await setPersonOverride(event.id, nameless.id, "include", { name: "Zé" });

    await setPersonOverride(event.id, nameless.id, null);

    const after = await reloadPerson(nameless.id);
    expect(after.override).toBeNull();
    expect(after.nameOverride).toBe("Zé");
  });

  it("can preset while the form is still open", async () => {
    const event = await createEvent({ stage: "collecting" });
    const person = await addPerson(event.id);

    expect(await setPersonOverride(event.id, person.id, "exclude")).toEqual({ ok: true });
  });

  it.each(["draft", "drawn"] as const)("refuses in %s", async (stage) => {
    const event = await createEvent({ stage });
    const person = await addPerson(event.id);

    expect(await setPersonOverride(event.id, person.id, "exclude")).toEqual({ ok: false, code: "wrong_stage" });

    expect((await reloadPerson(person.id)).override).toBeNull();
  });

  it("refuses someone from another Event", async () => {
    const event = await createEvent({ stage: "closed" });
    const other = await createEvent({ stage: "closed" });
    const stranger = await addPerson(other.id);

    expect(await setPersonOverride(event.id, stranger.id, "exclude")).toEqual({ ok: false, code: "not_found" });

    expect((await reloadPerson(stranger.id)).override).toBeNull();
  });

  it("reports an Event that doesn't exist", async () => {
    const event = await createEvent({ stage: "closed" });
    const person = await addPerson(event.id);

    expect(await setPersonOverride("00000000-0000-4000-8000-000000000000", person.id, "exclude")).toEqual({
      ok: false,
      code: "not_found",
    });
  });
});

describe("setWinnerOverride", () => {
  beforeEach(resetDatabase);

  it("stores a Variation pick apart from the Tally, and clears it", async () => {
    const event = await createEvent({ stage: "closed" });
    const inimigo = await addVariation(event.id, "Inimigo Secreto", 0);
    const amigolate = await addVariation(event.id, "Amigolate", 1);
    await voter(event.id, [inimigo.id]);

    expect(await setWinnerOverride(event.id, "variation", amigolate.id)).toEqual({ ok: true });
    expect((await reloadEvent(event.id)).variationOverrideId).toBe(amigolate.id);
    const picked = await currentTally(event.id);
    expect(picked.variation.winnerId).toBe(amigolate.id);
    expect(picked.variation.overrideDisagrees).toBe(true);

    expect(await setWinnerOverride(event.id, "variation", null)).toEqual({ ok: true });
    expect((await currentTally(event.id)).variation.winnerId).toBe(inimigo.id);
  });

  it("stores a Price Range pick", async () => {
    const event = await createEvent({ stage: "closed" });
    const barato = await addPriceRange(event.id, "Até R$ 50", 0);

    expect(await setWinnerOverride(event.id, "priceRange", barato.id)).toEqual({ ok: true });

    expect((await reloadEvent(event.id)).priceRangeOverrideId).toBe(barato.id);
  });

  it("refuses an option from another Event, or of the other kind", async () => {
    const event = await createEvent({ stage: "closed" });
    const other = await createEvent({ stage: "closed" });
    const foreign = await addVariation(other.id, "De outro evento", 0);
    const barato = await addPriceRange(event.id, "Até R$ 50", 0);

    expect(await setWinnerOverride(event.id, "variation", foreign.id)).toEqual({ ok: false, code: "not_found" });
    expect(await setWinnerOverride(event.id, "variation", barato.id)).toEqual({ ok: false, code: "not_found" });

    expect((await reloadEvent(event.id)).variationOverrideId).toBeNull();
  });

  it.each(["draft", "drawn"] as const)("refuses in %s", async (stage) => {
    const event = await createEvent({ stage });
    const inimigo = await addVariation(event.id, "Inimigo Secreto", 0);

    expect(await setWinnerOverride(event.id, "variation", inimigo.id)).toEqual({ ok: false, code: "wrong_stage" });
  });
});

describe("overrides across a reopen", () => {
  beforeEach(resetDatabase);

  it("survive it, and recalculate against the new answers", async () => {
    const event = await createEvent({ stage: "collecting" });
    const inimigo = await addVariation(event.id, "Inimigo Secreto", 0);
    const amigolate = await addVariation(event.id, "Amigolate", 1);
    const barato = await addPriceRange(event.id, "Até R$ 50", 0);
    const medio = await addPriceRange(event.id, "R$ 50 a R$ 100", 1);
    await voter(event.id, [inimigo.id], medio.id);
    const excluded = await voter(event.id, [amigolate.id], barato.id);
    const included = await addPerson(event.id, { nameOverride: "Tia Marta" });

    await closeEvent(event.id);
    await setWinnerOverride(event.id, "variation", amigolate.id);
    await setWinnerOverride(event.id, "priceRange", barato.id);
    await setPersonOverride(event.id, excluded.id, "exclude");
    await setPersonOverride(event.id, included.id, "include");

    await reopenEvent(event.id, { deadlineAt: null });

    const reopened = await reloadEvent(event.id);
    expect(reopened.stage).toBe("collecting");
    expect(reopened.variationOverrideId).toBe(amigolate.id);
    expect(reopened.priceRangeOverrideId).toBe(barato.id);
    expect((await reloadPerson(excluded.id)).override).toBe("exclude");
    expect((await reloadPerson(included.id)).override).toBe("include");

    const result = await currentTally(event.id);
    expect(result.variation.winnerId).toBe(amigolate.id);
    expect(result.variation.overrideDisagrees).toBe(true);
    expect(result.eligibleIds).toEqual([included.id]);
  });
});

describe("loadTallySnapshot", () => {
  beforeEach(resetDatabase);

  it("carries everything the Tally decides on, and no contact details", async () => {
    const event = await createEvent({ stage: "closed" });
    const inimigo = await addVariation(event.id, "Inimigo Secreto", 0);
    const barato = await addPriceRange(event.id, "Até R$ 50", 0);
    const ana = await voter(event.id, [inimigo.id], barato.id);

    const snapshot = await loadTallySnapshot(db(), event);

    expect(snapshot.variations).toEqual([{ id: inimigo.id, position: 0 }]);
    expect(snapshot.priceRanges).toEqual([{ id: barato.id, position: 0 }]);
    expect(snapshot.people).toEqual([
      { id: ana.id, answerStatus: "participating", override: null, ticks: [inimigo.id], priceVoteId: barato.id, removed: false },
    ]);
  });

  it("marks someone removed from the draw, without inventing an override for them", async () => {
    const event = await createEvent({ stage: "drawn" });
    const removed = await addPerson(event.id, { removedFromDrawAt: new Date() });

    const snapshot = await loadTallySnapshot(db(), event);

    expect(snapshot.people[0]).toMatchObject({ id: removed.id, override: null, removed: true });
  });

  it("only reads this Event's people", async () => {
    const event = await createEvent({ stage: "closed" });
    const other = await createEvent({ stage: "closed" });
    await addPerson(other.id);

    expect((await loadTallySnapshot(db(), event)).people).toEqual([]);
  });
});
