import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { countUpdates, resendFailedUpdates } from "../src/domain/draw/results";
import { adjustDraw } from "../src/domain/draw/repair-chain";
import { drawEvent } from "../src/domain/draw/run";
import { announceStarter, chooseStarter, drawStarter, starterCandidates, starterSummary } from "../src/domain/draw/starter";
import { resetDatabase } from "./helpers/db";
import { addOptions, answered, chainOf, expectSingleLoop, ids, outboxOf, recipients } from "./helpers/draw-fixtures";
import { addPerson, createEvent, reloadEvent, reloadPerson } from "./helpers/event-fixtures";
import { stubWhatsappEnv } from "./helpers/whatsapp";

const { outboxMessages, people } = schema;
const NOW = new Date("2026-12-20T12:00:00Z");

type Chain = Awaited<ReturnType<typeof chainOf>>;
const receiverOf = (chain: Chain, id: string) => chain.find((pair) => pair.giverId === id)?.receiverId;
const giverOf = (chain: Chain, id: string) => chain.find((pair) => pair.receiverId === id)?.giverId as string;

/** A drawn Event with this many people in the loop, one person left out and one who never answered. */
async function drawnEvent(size: number) {
  const event = await createEvent({ stage: "closed", closeReason: "manual", closedAt: NOW, name: "Natal" });
  const { inimigo, amigolate, middle } = await addOptions(event.id);
  const members = [];
  for (let index = 0; index < size; index += 1) {
    members.push(await answered(event.id, [inimigo], middle, `Pessoa ${index}`));
  }
  const leftOut = await answered(event.id, [amigolate], null, "Fora");
  const silent = await addPerson(event.id, { panelName: "Apelido" });
  const result = await drawEvent(event.id, { now: NOW });
  if (!result.ok) throw new Error(result.code);
  return { event, members, leftOut, silent, chain: await chainOf(event.id) };
}

/** Two people the chain has side by side, giver first, and two it doesn't. */
function adjacentAndApart(chain: Chain) {
  const first = chain[0].giverId;
  const second = receiverOf(chain, first) as string;
  const third = receiverOf(chain, second) as string;
  return { together: [first, second], apart: [first, third] };
}

describe("adjustDraw, absent people out and latecomers in", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("puts a latecomer where the absent person was, so only that giver changes", async () => {
    const { event, members, leftOut, chain } = await drawnEvent(5);
    const [absent] = members;

    expect(await adjustDraw(event.id, { absentIds: [absent.id], joiningIds: [leftOut.id] }, { now: NOW })).toEqual({
      ok: true,
    });

    const after = await chainOf(event.id);
    expectSingleLoop(after, ids(...members.slice(1), leftOut));
    const giver = giverOf(chain, absent.id);
    expect(receiverOf(after, giver)).toBe(leftOut.id);
    expect(receiverOf(after, leftOut.id)).toBe(receiverOf(chain, absent.id));
    for (const pair of after.filter((p) => p.giverId !== giver && p.giverId !== leftOut.id)) {
      expect(receiverOf(chain, pair.giverId)).toBe(pair.receiverId);
    }
    expect(await recipients(event.id, "update")).toEqual([giver]);
    expect(await recipients(event.id, "result")).toEqual(ids(...members, leftOut));
  });

  it("refuses more latecomers than absent people without a volunteer, and then changes only the volunteer", async () => {
    const { event, members, leftOut, silent, chain } = await drawnEvent(5);
    const [absent, volunteer] = members;
    const joiningIds = [leftOut.id, silent.id];
    const names = { [silent.id]: "Sílvia" };

    expect((await adjustDraw(event.id, { absentIds: [absent.id], joiningIds, names })).ok).toBe(false);
    expect(await chainOf(event.id)).toEqual(chain);

    expect(
      await adjustDraw(event.id, { absentIds: [absent.id], joiningIds, names, volunteerIds: [volunteer.id] }),
    ).toEqual({ ok: true });

    const after = await chainOf(event.id);
    expectSingleLoop(after, ids(...members.slice(1), leftOut, silent));
    const mayChange = new Set([giverOf(chain, absent.id), volunteer.id]);
    for (const pair of after.filter((p) => receiverOf(chain, p.giverId) !== undefined)) {
      if (!mayChange.has(pair.giverId)) expect(receiverOf(chain, pair.giverId)).toBe(pair.receiverId);
    }
    expect(await countUpdates(event.id)).toEqual({ total: 2, failed: 0 });
  });

  it("refuses an absent person as a volunteer", async () => {
    const { event, members, leftOut, silent } = await drawnEvent(5);
    const answer = await adjustDraw(event.id, {
      absentIds: [members[0].id],
      joiningIds: [leftOut.id, silent.id],
      names: { [silent.id]: "Sílvia" },
      volunteerIds: [members[0].id],
    });
    expect(answer.ok).toBe(false);
  });

  it("brings in a new number with the name typed, and sends them a Result", async () => {
    const { event, members } = await drawnEvent(4);

    const answer = await adjustDraw(
      event.id,
      { absentIds: [], joiningIds: [], volunteerIds: [members[0].id], newPeople: "Zeca Pagodinho, 48 99999-7777", consent: true },
      { now: NOW },
    );

    expect(answer).toEqual({ ok: true });
    const [zeca] = await db().select().from(people).where(and(eq(people.eventId, event.id), eq(people.phone, "5548999997777")));
    expect(zeca).toMatchObject({ nameOverride: "Zeca Pagodinho", panelName: "Zeca Pagodinho", override: "include" });
    expectSingleLoop(await chainOf(event.id), [...ids(...members), zeca.id]);
    expect((await recipients(event.id, "result")).includes(zeca.id)).toBe(true);
    expect(await recipients(event.id, "update")).toHaveLength(1);
  });

  it("needs consent and a name for new numbers, changing nothing without them", async () => {
    const { event, chain } = await drawnEvent(3);

    const noConsent = await adjustDraw(event.id, { absentIds: [], joiningIds: [], newPeople: "Zeca 48999997777" });
    const noName = await adjustDraw(event.id, { absentIds: [], joiningIds: [], newPeople: "48999997777", consent: true });

    expect(noConsent.ok).toBe(false);
    expect(noName.ok).toBe(false);
    expect(await chainOf(event.id)).toEqual(chain);
    expect(await db().select().from(people).where(eq(people.phone, "5548999997777"))).toEqual([]);
  });

  it("needs a typed name for someone joining with only a panel nickname, and saves it", async () => {
    const { event, silent, members } = await drawnEvent(3);
    const volunteerIds = [members[0].id];

    expect((await adjustDraw(event.id, { absentIds: [], joiningIds: [silent.id], volunteerIds })).ok).toBe(false);
    expect(
      await adjustDraw(event.id, {
        absentIds: [],
        joiningIds: [silent.id],
        volunteerIds,
        names: { [silent.id]: "  Sílvia  Souza " },
      }),
    ).toEqual({ ok: true });
    expect((await reloadPerson(silent.id)).nameOverride).toBe("Sílvia Souza");
  });

  it("lets someone taken out earlier come back", async () => {
    const { event, members } = await drawnEvent(4);
    await adjustDraw(event.id, { absentIds: [members[0].id], joiningIds: [] }, { now: NOW });

    expect(await adjustDraw(event.id, { absentIds: [], joiningIds: [members[0].id], volunteerIds: [members[1].id] })).toEqual({
      ok: true,
    });

    expect((await reloadPerson(members[0].id)).removedFromDrawAt).toBeNull();
    expectSingleLoop(await chainOf(event.id), ids(...members));
  });

  it("counts the same Updates whether the absent people drew each other or not", async () => {
    const first = await drawnEvent(6);
    const second = await drawnEvent(6);
    const { together } = adjacentAndApart(first.chain);
    const { apart } = adjacentAndApart(second.chain);

    await adjustDraw(first.event.id, { absentIds: together, joiningIds: [] }, { now: NOW });
    await adjustDraw(second.event.id, { absentIds: apart, joiningIds: [] }, { now: NOW });

    expect(await countUpdates(first.event.id)).toEqual({ total: 2, failed: 0 });
    expect(await countUpdates(second.event.id)).toEqual({ total: 2, failed: 0 });
    // Only real ones go out: the padding is recorded as already dropped.
    const queued = async (eventId: string) =>
      (await outboxOf(eventId, "update")).filter((row) => row.state === "queued").length;
    expect(await queued(first.event.id)).toBe(1);
    expect(await queued(second.event.id)).toBe(2);
  });

  it("never resends the padding as a failure", async () => {
    const { event, chain } = await drawnEvent(6);
    await adjustDraw(event.id, { absentIds: adjacentAndApart(chain).together, joiningIds: [] }, { now: NOW });

    await resendFailedUpdates(event.id);

    expect((await outboxOf(event.id, "update")).filter((row) => row.state === "queued")).toHaveLength(1);
  });

  it("answers with nothing but success", async () => {
    const { event, members, leftOut } = await drawnEvent(5);

    const answer = await adjustDraw(event.id, { absentIds: [members[0].id], joiningIds: [leftOut.id] });

    expect(Object.keys(answer)).toEqual(["ok"]);
  });

  it("refuses an adjustment with nobody in it", async () => {
    const { event } = await drawnEvent(3);
    expect((await adjustDraw(event.id, { absentIds: [], joiningIds: [] })).ok).toBe(false);
  });

  it("refuses someone absent who isn't in the chain, or a latecomer who already is", async () => {
    const { event, members, leftOut, chain } = await drawnEvent(3);

    expect((await adjustDraw(event.id, { absentIds: [leftOut.id], joiningIds: [] })).ok).toBe(false);
    expect((await adjustDraw(event.id, { absentIds: [], joiningIds: [members[0].id] })).ok).toBe(false);
    expect(
      (await adjustDraw(event.id, { absentIds: [], joiningIds: [], newPeople: `Outra ${members[0].phone}`, consent: true })).ok,
    ).toBe(false);
    expect(await chainOf(event.id)).toEqual(chain);
  });

  it("refuses leaving fewer than 2 people", async () => {
    const { event, members } = await drawnEvent(3);
    expect((await adjustDraw(event.id, { absentIds: ids(members[0], members[1]), joiningIds: [] })).ok).toBe(false);
  });

  it("refuses an Event that isn't drawn", async () => {
    const event = await createEvent({ stage: "closed" });
    const person = await addPerson(event.id, { fullName: "Ana" });
    expect((await adjustDraw(event.id, { absentIds: [], joiningIds: [person.id] })).ok).toBe(false);
  });
});

describe("who starts", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  const starterRows = (eventId: string) =>
    db()
      .select()
      .from(outboxMessages)
      .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.kind, "starter")));

  it("draws someone in the chain and tells nobody until announced", async () => {
    const { event, members } = await drawnEvent(4);

    expect(await drawStarter(event.id, { rng: () => 2 })).toEqual({ ok: true });

    const after = await reloadEvent(event.id);
    expect(after.starterPersonId).toBe(members[2].id);
    expect(after.starterAnnouncedAt).toBeNull();
    expect(await starterRows(event.id)).toEqual([]);
  });

  it("announces to everyone in the chain, and nobody outside it", async () => {
    const { event, members } = await drawnEvent(4);
    await adjustDraw(event.id, { absentIds: [members[3].id], joiningIds: [] });
    await drawStarter(event.id);

    expect(await announceStarter(event.id, NOW)).toEqual({ ok: true });

    expect((await starterRows(event.id)).map((row) => row.personId).sort()).toEqual(ids(...members.slice(0, 3)));
    expect((await reloadEvent(event.id)).starterAnnouncedAt).toEqual(NOW);
    expect(await starterSummary(await reloadEvent(event.id))).toMatchObject({
      audience: 3,
      messages: { total: 3, failed: 0 },
    });
  });

  it("lets the admin pick the starter, only from the chain, and takes back an announcement", async () => {
    const { event, leftOut, members } = await drawnEvent(4);
    await adjustDraw(event.id, { absentIds: [members[3].id], joiningIds: [] });

    expect((await starterCandidates(event.id)).map((person) => person.id).sort()).toEqual(ids(...members.slice(0, 3)));
    expect((await chooseStarter(event.id, members[3].id)).ok).toBe(false);
    expect((await chooseStarter(event.id, leftOut.id)).ok).toBe(false);

    expect(await chooseStarter(event.id, members[1].id)).toEqual({ ok: true });
    expect((await reloadEvent(event.id)).starterPersonId).toBe(members[1].id);
    await announceStarter(event.id);

    expect(await chooseStarter(event.id, members[2].id)).toEqual({ ok: true });
    const after = await reloadEvent(event.id);
    expect(after.starterPersonId).toBe(members[2].id);
    expect(after.starterAnnouncedAt).toBeNull();
  });

  it("refuses announcing twice, and drawing again takes the announcement back", async () => {
    const { event } = await drawnEvent(3);
    await drawStarter(event.id);
    await announceStarter(event.id);

    expect((await announceStarter(event.id)).ok).toBe(false);
    await drawStarter(event.id);
    expect((await reloadEvent(event.id)).starterAnnouncedAt).toBeNull();
    expect(await announceStarter(event.id)).toEqual({ ok: true });
  });

  it("clears the starter when they turn out to be absent", async () => {
    const { event, members } = await drawnEvent(4);
    await drawStarter(event.id, { rng: () => 0 });
    await announceStarter(event.id);

    await adjustDraw(event.id, { absentIds: [members[0].id], joiningIds: [] });

    expect((await reloadEvent(event.id)).starterPersonId).toBeNull();
  });

  it("tells latecomers who starts once it's been announced", async () => {
    const { event, leftOut, members } = await drawnEvent(3);
    await drawStarter(event.id);
    await announceStarter(event.id);

    await adjustDraw(event.id, { absentIds: [], joiningIds: [leftOut.id], volunteerIds: [members[0].id] });

    expect((await starterRows(event.id)).map((row) => row.personId)).toContain(leftOut.id);
  });

  it("refuses before the draw, and announcing before drawing", async () => {
    const closed = await createEvent({ stage: "closed" });
    expect((await drawStarter(closed.id)).ok).toBe(false);

    const { event } = await drawnEvent(3);
    expect((await announceStarter(event.id)).ok).toBe(false);
  });
});
