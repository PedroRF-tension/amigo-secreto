import { eq, inArray, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { getEvent, listPriceRanges, listVariations } from "../src/domain/events/queries";
import {
  addOption,
  countAnswered,
  createEvent,
  deleteEvent,
  listOptionsForEditing,
  moveOption,
  removeOption,
  renameOption,
  updateEventDetails,
  updateSchedule,
} from "../src/domain/events/setup";
import { resetDatabase } from "./helpers/db";

const { events, messageStatuses, outboxMessages, people, priceRanges, variationVotes, variations, drawAssignments } =
  schema;

const NOW = new Date("2026-11-04T12:00:00Z");
const TOMORROW = new Date("2026-11-05T12:00:00Z");
const NEXT_WEEK = new Date("2026-11-11T12:00:00Z");
const YESTERDAY = new Date("2026-11-03T12:00:00Z");

type Stage = "draft" | "collecting" | "closed" | "drawn";
const AFTER_INVITES: Stage[] = ["collecting", "closed", "drawn"];
const EDITABLE_OPTIONS: Stage[] = ["draft", "collecting", "closed"];

let phoneCounter = 0;

async function newEvent(stage: Stage = "draft", overrides: { deadlineAt?: Date | null; autoDraw?: boolean } = {}) {
  const result = await createEvent(
    {
      name: "Natal",
      organizerName: "Pedro",
      variations: ["Amigo Secreto", "Inimigo Secreto"],
      priceRanges: ["Até R$ 50", "R$ 50 a R$ 100", "R$ 100 a R$ 200"],
      deadlineAt: overrides.deadlineAt ?? null,
      autoDraw: overrides.autoDraw ?? false,
    },
    NOW,
  );
  if (!result.ok) throw new Error(result.error);
  if (stage !== "draft") {
    await db().update(events).set({ stage, invitesSentAt: NOW }).where(eq(events.id, result.eventId));
  }
  return result.eventId;
}

async function addPerson(eventId: string, answerStatus: "none" | "participating" = "none") {
  phoneCounter += 1;
  const phone = `55489${String(phoneCounter).padStart(8, "0")}`;
  const [person] = await db()
    .insert(people)
    .values({
      eventId,
      phone,
      phoneKey: `5548${phone.slice(-8)}`,
      flowToken: `token-${phoneCounter}-${Math.random()}`,
      consentAt: NOW,
      answerStatus,
      answeredAt: answerStatus === "none" ? null : NOW,
    })
    .returning();
  return person;
}

async function tick(eventId: string, variationId: string) {
  const person = await addPerson(eventId, "participating");
  await db().insert(variationVotes).values({ personId: person.id, variationId });
  return person;
}

async function votePrice(eventId: string, priceRangeId: string) {
  const person = await addPerson(eventId, "participating");
  await db().update(people).set({ priceVoteId: priceRangeId }).where(eq(people.id, person.id));
}

/**
 * Connections open lazily, so without this the first transaction of a race commits while the others
 * are still authenticating, and they run one after another: the race test passes with no lock at all.
 */
async function openConnections() {
  await Promise.all(Array.from({ length: 8 }, () => db().execute(sql`select pg_sleep(0.05)`)));
}

const titlesOf = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`);
const labels = async (eventId: string) => (await listVariations(eventId)).map((v) => v.label);
const priceLabels = async (eventId: string) => (await listPriceRanges(eventId)).map((p) => p.label);

beforeEach(resetDatabase);

describe("updateEventDetails", () => {
  it("edits the names before invites go out", async () => {
    const id = await newEvent();
    const result = await updateEventDetails(id, { name: " Natal 2026 ", organizerName: "Ana" });
    expect(result.ok).toBe(true);
    expect(await getEvent(id)).toMatchObject({ name: "Natal 2026", organizerName: "Ana" });
  });

  it("refuses a blank name", async () => {
    const id = await newEvent();
    expect((await updateEventDetails(id, { name: "  ", organizerName: "Ana" })).ok).toBe(false);
    expect((await getEvent(id))?.name).toBe("Natal");
  });

  it.each(AFTER_INVITES)("locks the names, which invites already carry, in %s", async (stage) => {
    const id = await newEvent(stage);
    expect((await updateEventDetails(id, { name: "Outro", organizerName: "Ana" })).ok).toBe(false);
    expect(await getEvent(id)).toMatchObject({ name: "Natal", organizerName: "Pedro" });
  });

  it("reports an Event that doesn't exist", async () => {
    const result = await updateEventDetails("00000000-0000-4000-8000-000000000000", {
      name: "A",
      organizerName: "B",
    });
    expect(result.ok).toBe(false);
  });
});

describe("updateSchedule", () => {
  it("edits the deadline and auto-draw together before invites go out", async () => {
    const id = await newEvent();
    expect((await updateSchedule(id, { deadlineAt: TOMORROW, autoDraw: true }, NOW)).ok).toBe(true);
    expect(await getEvent(id)).toMatchObject({ deadlineAt: TOMORROW, autoDraw: true });
  });

  it("refuses auto-draw without a deadline", async () => {
    const id = await newEvent();
    expect((await updateSchedule(id, { deadlineAt: null, autoDraw: true }, NOW)).ok).toBe(false);
    expect((await getEvent(id))?.autoDraw).toBe(false);
  });

  it.each(AFTER_INVITES)("always lets the deadline change in %s", async (stage) => {
    const id = await newEvent(stage, { deadlineAt: TOMORROW });
    expect((await updateSchedule(id, { deadlineAt: NEXT_WEEK, autoDraw: false }, NOW)).ok).toBe(true);
    expect((await getEvent(id))?.deadlineAt).toEqual(NEXT_WEEK);
  });

  it("refuses a new deadline in the past, since the sweep would close the Event within a minute", async () => {
    const id = await newEvent("collecting", { deadlineAt: TOMORROW });
    expect((await updateSchedule(id, { deadlineAt: YESTERDAY, autoDraw: false }, NOW)).ok).toBe(false);
    expect((await getEvent(id))?.deadlineAt).toEqual(TOMORROW);
  });

  it("lets a deadline that already passed stay as it is", async () => {
    const id = await newEvent("closed", { deadlineAt: TOMORROW });
    const later = new Date("2026-12-01T12:00:00Z");
    expect((await updateSchedule(id, { deadlineAt: TOMORROW, autoDraw: false }, later)).ok).toBe(true);
    expect((await getEvent(id))?.deadlineAt).toEqual(TOMORROW);
  });

  it("clears the deadline, switching off the auto-draw that needs it", async () => {
    const id = await newEvent("collecting", { deadlineAt: TOMORROW, autoDraw: true });
    expect((await updateSchedule(id, { deadlineAt: null, autoDraw: true }, NOW)).ok).toBe(true);
    expect(await getEvent(id)).toMatchObject({ deadlineAt: null, autoDraw: false });
  });

  it("doesn't let auto-draw change after invites go out", async () => {
    const off = await newEvent("collecting", { deadlineAt: TOMORROW, autoDraw: false });
    expect((await updateSchedule(off, { deadlineAt: TOMORROW, autoDraw: true }, NOW)).ok).toBe(false);
    expect((await getEvent(off))?.autoDraw).toBe(false);

    const on = await newEvent("collecting", { deadlineAt: TOMORROW, autoDraw: true });
    expect((await updateSchedule(on, { deadlineAt: TOMORROW, autoDraw: false }, NOW)).ok).toBe(false);
    expect((await getEvent(on))?.autoDraw).toBe(true);
  });
});

describe("addOption", () => {
  it.each(EDITABLE_OPTIONS)("adds an option at the end of its list in %s", async (stage) => {
    const id = await newEvent(stage);
    expect((await addOption(id, "variation", " Amigolate ")).ok).toBe(true);
    expect((await addOption(id, "priceRange", "Acima de R$ 200")).ok).toBe(true);
    expect((await labels(id)).at(-1)).toBe("Amigolate");
    expect((await priceLabels(id)).at(-1)).toBe("Acima de R$ 200");
  });

  it("refuses after the draw, when nobody can tick it", async () => {
    const id = await newEvent("drawn");
    expect((await addOption(id, "variation", "Amigolate")).ok).toBe(false);
    expect(await labels(id)).toHaveLength(2);
  });

  it("refuses a title too long or repeated", async () => {
    const id = await newEvent();
    expect((await addOption(id, "variation", "x".repeat(31))).ok).toBe(false);
    expect((await addOption(id, "variation", "amigo secreto")).ok).toBe(false);
    expect(await labels(id)).toHaveLength(2);
  });

  it("stops at 20 Variations and 20 Price Ranges", async () => {
    const id = await newEvent();
    for (let i = 3; i <= 20; i += 1) expect((await addOption(id, "variation", `V ${i}`)).ok).toBe(true);
    expect((await addOption(id, "variation", "V 21")).ok).toBe(false);
    for (let i = 4; i <= 20; i += 1) expect((await addOption(id, "priceRange", `P ${i}`)).ok).toBe(true);
    expect((await addOption(id, "priceRange", "P 21")).ok).toBe(false);
  });

  it("keeps the limit under concurrent adds", async () => {
    const id = await newEvent();
    for (let i = 3; i <= 19; i += 1) await addOption(id, "variation", `V ${i}`);
    await openConnections();
    const results = await Promise.all(titlesOf("Nova", 8).map((label) => addOption(id, "variation", label)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await labels(id)).toHaveLength(20);
  });
});

describe("countAnswered", () => {
  it("counts everyone whose first submission is final", async () => {
    const id = await newEvent("collecting");
    await addPerson(id, "none");
    await addPerson(id, "participating");
    await addPerson(id, "participating");
    const other = await newEvent("collecting");
    await addPerson(other, "participating");

    expect(await countAnswered(id)).toBe(2);
  });
});

describe("listOptionsForEditing", () => {
  it("gives each option's votes, in order, so the panel knows what can't be removed", async () => {
    const id = await newEvent("collecting");
    const [amigo, inimigo] = await listVariations(id);
    const [cheap] = await listPriceRanges(id);
    await tick(id, amigo.id);
    await tick(id, amigo.id);
    await votePrice(id, cheap.id);

    const options = await listOptionsForEditing(id);

    expect(options.variations).toEqual([
      { id: amigo.id, label: "Amigo Secreto", votes: 2 },
      { id: inimigo.id, label: "Inimigo Secreto", votes: 0 },
    ]);
    expect(options.priceRanges.map((p) => [p.label, p.votes])).toEqual([
      ["Até R$ 50", 1],
      ["R$ 50 a R$ 100", 0],
      ["R$ 100 a R$ 200", 0],
    ]);
  });
});

describe("renameOption", () => {
  it.each(EDITABLE_OPTIONS)("renames an option in %s", async (stage) => {
    const id = await newEvent(stage);
    const [first] = await listVariations(id);
    expect((await renameOption(id, "variation", first.id, "Amigo Oculto")).ok).toBe(true);
    expect(await labels(id)).toEqual(["Amigo Oculto", "Inimigo Secreto"]);
  });

  it("renames an option that already has votes", async () => {
    const id = await newEvent("collecting");
    const [first] = await listVariations(id);
    await tick(id, first.id);
    expect((await renameOption(id, "variation", first.id, "Amigo Oculto")).ok).toBe(true);
  });

  it("lets an option keep its own title with different capitals", async () => {
    const id = await newEvent();
    const [first] = await listVariations(id);
    expect((await renameOption(id, "variation", first.id, "AMIGO SECRETO")).ok).toBe(true);
  });

  it("refuses a title too long or used by another option", async () => {
    const id = await newEvent();
    const [first] = await listVariations(id);
    expect((await renameOption(id, "variation", first.id, "x".repeat(31))).ok).toBe(false);
    expect((await renameOption(id, "variation", first.id, "Inimigo Secreto")).ok).toBe(false);
    expect(await labels(id)).toEqual(["Amigo Secreto", "Inimigo Secreto"]);
  });

  it("refuses after the draw", async () => {
    const id = await newEvent("drawn");
    const [first] = await listVariations(id);
    expect((await renameOption(id, "variation", first.id, "Outro")).ok).toBe(false);
  });

  it("can't reach another Event's option", async () => {
    const id = await newEvent();
    const other = await newEvent();
    const [theirs] = await listVariations(other);
    expect((await renameOption(id, "variation", theirs.id, "Invadido")).ok).toBe(false);
    expect((await labels(other))[0]).toBe("Amigo Secreto");
  });
});

describe("moveOption", () => {
  it("swaps a Price Range with its neighbor, which is what decides ascending order", async () => {
    const id = await newEvent();
    const [, middle] = await listPriceRanges(id);
    expect((await moveOption(id, "priceRange", middle.id, "up")).ok).toBe(true);
    expect(await priceLabels(id)).toEqual(["R$ 50 a R$ 100", "Até R$ 50", "R$ 100 a R$ 200"]);
    expect((await moveOption(id, "priceRange", middle.id, "down")).ok).toBe(true);
    expect((await moveOption(id, "priceRange", middle.id, "down")).ok).toBe(true);
    expect(await priceLabels(id)).toEqual(["Até R$ 50", "R$ 100 a R$ 200", "R$ 50 a R$ 100"]);
  });

  it("does nothing at the end of the list", async () => {
    const id = await newEvent();
    const [first] = await listPriceRanges(id);
    expect((await moveOption(id, "priceRange", first.id, "up")).ok).toBe(true);
    expect((await priceLabels(id))[0]).toBe("Até R$ 50");
  });

  it("places an option added after invites, keeping the list ascending", async () => {
    const id = await newEvent("collecting");
    await addOption(id, "priceRange", "Até R$ 20");
    const added = (await listPriceRanges(id)).at(-1)!;
    for (let i = 0; i < 3; i += 1) await moveOption(id, "priceRange", added.id, "up");
    expect((await priceLabels(id))[0]).toBe("Até R$ 20");
  });

  it("refuses after the draw", async () => {
    const id = await newEvent("drawn");
    const [, second] = await listPriceRanges(id);
    expect((await moveOption(id, "priceRange", second.id, "up")).ok).toBe(false);
  });
});

describe("removeOption", () => {
  it.each(EDITABLE_OPTIONS)("removes an option without votes in %s", async (stage) => {
    const id = await newEvent(stage);
    const [first] = await listVariations(id);
    expect((await removeOption(id, "variation", first.id)).ok).toBe(true);
    expect(await labels(id)).toEqual(["Inimigo Secreto"]);
  });

  it("refuses a Variation with votes", async () => {
    const id = await newEvent("collecting");
    const [first] = await listVariations(id);
    await tick(id, first.id);
    expect((await removeOption(id, "variation", first.id)).ok).toBe(false);
    expect(await labels(id)).toHaveLength(2);
  });

  it("refuses a Price Range with votes", async () => {
    const id = await newEvent("collecting");
    const [first] = await listPriceRanges(id);
    await votePrice(id, first.id);
    expect((await removeOption(id, "priceRange", first.id)).ok).toBe(false);
    expect(await priceLabels(id)).toHaveLength(3);
  });

  it("refuses the last option of its kind", async () => {
    const id = await newEvent();
    const [first, second] = await listVariations(id);
    expect((await removeOption(id, "variation", first.id)).ok).toBe(true);
    expect((await removeOption(id, "variation", second.id)).ok).toBe(false);
    expect(await labels(id)).toEqual(["Inimigo Secreto"]);
  });

  it("keeps at least one option when two removals race", async () => {
    const id = await newEvent();
    const [first, second] = await listVariations(id);
    await openConnections();
    const results = await Promise.all([
      removeOption(id, "variation", first.id),
      removeOption(id, "variation", second.id),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await labels(id)).toHaveLength(1);
  });

  it("refuses the option picked as a winner override, which has no foreign key to protect it", async () => {
    const id = await newEvent("closed");
    const [variation] = await listVariations(id);
    const [priceRange] = await listPriceRanges(id);
    await db()
      .update(events)
      .set({ variationOverrideId: variation.id, priceRangeOverrideId: priceRange.id })
      .where(eq(events.id, id));

    expect((await removeOption(id, "variation", variation.id)).ok).toBe(false);
    expect((await removeOption(id, "priceRange", priceRange.id)).ok).toBe(false);
  });

  it("refuses after the draw", async () => {
    const id = await newEvent("drawn");
    const [first] = await listVariations(id);
    expect((await removeOption(id, "variation", first.id)).ok).toBe(false);
  });

  it("can't reach another Event's option", async () => {
    const id = await newEvent();
    const other = await newEvent();
    const [theirs] = await listVariations(other);
    expect((await removeOption(id, "variation", theirs.id)).ok).toBe(false);
    expect(await labels(other)).toHaveLength(2);
  });
});

describe("deleteEvent", () => {
  async function fullEvent() {
    const id = await newEvent("drawn");
    const [variation] = await listVariations(id);
    const [priceRange] = await listPriceRanges(id);
    const ana = await tick(id, variation.id);
    const bruno = await tick(id, variation.id);
    await db().update(people).set({ priceVoteId: priceRange.id }).where(inArray(people.id, [ana.id, bruno.id]));
    await db().insert(drawAssignments).values([
      { eventId: id, giverId: ana.id, receiverId: bruno.id },
      { eventId: id, giverId: bruno.id, receiverId: ana.id },
    ]);
    const [message] = await db()
      .insert(outboxMessages)
      .values({ eventId: id, personId: ana.id, kind: "result", state: "sent", wamid: `wamid-${id}` })
      .returning();
    await db().insert(messageStatuses).values([
      // Linked by the outbox ID, and by the wamid alone when the status beat the send response.
      { wamid: `wamid-${id}`, outboxId: message.id, status: "sent", occurredAt: NOW },
      { wamid: `wamid-${id}`, outboxId: null, status: "delivered", occurredAt: NOW },
    ]);
    return id;
  }

  it("permanently deletes everything the Event owns, votes and all", async () => {
    const id = await fullEvent();

    expect((await deleteEvent(id)).ok).toBe(true);

    expect(await db().select().from(events)).toEqual([]);
    expect(await db().select().from(variations)).toEqual([]);
    expect(await db().select().from(priceRanges)).toEqual([]);
    expect(await db().select().from(people)).toEqual([]);
    expect(await db().select().from(variationVotes)).toEqual([]);
    expect(await db().select().from(drawAssignments)).toEqual([]);
    expect(await db().select().from(outboxMessages)).toEqual([]);
    expect(await db().select().from(messageStatuses)).toEqual([]);
  });

  it("leaves other Events alone", async () => {
    const id = await fullEvent();
    const other = await fullEvent();

    await deleteEvent(id);

    expect((await db().select().from(events)).map((e) => e.id)).toEqual([other]);
    expect(await db().select().from(people)).toHaveLength(2);
    expect(await db().select().from(messageStatuses)).toHaveLength(2);
  });

  it("reports an Event that doesn't exist", async () => {
    expect((await deleteEvent("00000000-0000-4000-8000-000000000000")).ok).toBe(false);
  });
});
