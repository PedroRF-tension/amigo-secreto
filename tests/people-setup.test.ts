import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { listPeople } from "../src/domain/events/queries";
import { createEvent } from "../src/domain/events/setup";
import { addPeople } from "../src/domain/people/add";
import { getPersonAnswer as getPerson } from "../src/domain/answers";
import { correctPersonName, removePerson } from "../src/domain/people/edit";
import { resetDatabase } from "./helpers/db";

const { events, messageStatuses, outboxMessages, people } = schema;

const NOW = new Date("2026-11-04T12:00:00Z");
const MISSING = "00000000-0000-4000-8000-000000000000";

type Stage = "draft" | "collecting" | "closed" | "drawn";

async function newEvent(stage: Stage = "draft") {
  const result = await createEvent(
    {
      name: "Natal",
      organizerName: "Pedro",
      variations: ["Amigo Secreto"],
      priceRanges: ["Até R$ 50"],
      deadlineAt: null,
      autoDraw: false,
    },
    NOW,
  );
  if (!result.ok) throw new Error(result.error);
  if (stage !== "draft") {
    await db().update(events).set({ stage, invitesSentAt: NOW }).where(eq(events.id, result.eventId));
  }
  return result.eventId;
}

async function added(eventId: string, text: string) {
  const result = await addPeople(eventId, { text, consent: true }, NOW);
  if (!result.ok) throw new Error(result.error);
  return result;
}

async function invites(eventId: string) {
  return db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId));
}

async function onePerson(eventId: string) {
  await added(eventId, "Ana 48 99999-0001");
  const [person] = await listPeople(eventId);
  return person;
}

beforeEach(resetDatabase);

describe("addPeople", () => {
  it("requires the consent checkbox and saves nothing without it", async () => {
    const id = await newEvent();
    const result = await addPeople(id, { text: "48 99999-0001", consent: false }, NOW);
    expect(result.ok).toBe(false);
    expect(await listPeople(id)).toEqual([]);
  });

  it("saves the normalized number, the panel-only name, the consent moment and a Flow token", async () => {
    const id = await newEvent();
    const result = await added(id, "Ana Souza (48) 99999-0001\n48 98888-0002");
    expect(result.added).toBe(2);

    const [ana, other] = await listPeople(id);
    expect(ana).toMatchObject({
      phone: "5548999990001",
      phoneKey: "554899990001",
      panelName: "Ana Souza",
      fullName: null,
      consentAt: NOW,
      answerStatus: "none",
    });
    expect(other).toMatchObject({ phone: "5548988880002", panelName: null });
    expect(ana.flowToken.length).toBeGreaterThanOrEqual(40);
    expect(ana.flowToken).not.toBe(other.flowToken);
  });

  it("reports invalid lines and still adds the good ones", async () => {
    const id = await newEvent();
    const result = await added(id, "48 99999-0001\nnão é um número\n123");
    expect(result.added).toBe(1);
    expect(result.invalid.map((i) => i.line)).toEqual(["não é um número", "123"]);
    expect(await listPeople(id)).toHaveLength(1);
  });

  it("treats a number with and without the 9th digit as the same person in the Event", async () => {
    const id = await newEvent();
    await added(id, "Ana 48 99999-0001");

    const result = await added(id, "Aninha 48 9999-0001\n+55 48 99999-0001\n48 98888-0002");

    expect(result.added).toBe(1);
    expect(result.duplicates.map((d) => d.line)).toEqual(["Aninha 48 9999-0001", "+55 48 99999-0001"]);
    const everyone = await listPeople(id);
    expect(everyone).toHaveLength(2);
    expect(everyone[0].panelName).toBe("Ana");
  });

  it("reports repeats within one paste too", async () => {
    const id = await newEvent();
    const result = await added(id, "48 99999-0001\n48 9999-0001");
    expect(result.added).toBe(1);
    expect(result.duplicates).toHaveLength(1);
  });

  it("lets the same number join a different Event", async () => {
    const one = await newEvent();
    const two = await newEvent();
    await added(one, "48 99999-0001");
    expect((await added(two, "48 99999-0001")).added).toBe(1);
  });

  it("refuses a paste with no lines at all", async () => {
    const id = await newEvent();
    expect((await addPeople(id, { text: " \n ", consent: true }, NOW)).ok).toBe(false);
  });

  it("queues no invite while the Event is a draft, since #3's send does that", async () => {
    const id = await newEvent();
    await added(id, "48 99999-0001");
    expect(await invites(id)).toEqual([]);
  });

  it("queues one invite per person added while collecting", async () => {
    const id = await newEvent("collecting");
    await added(id, "Ana 48 99999-0001");

    const result = await added(id, "48 9999-0001\n48 98888-0002\n48 97777-0003");

    expect(result.added).toBe(2);
    const queued = await invites(id);
    expect(queued).toHaveLength(3);
    expect(queued.every((m) => m.kind === "invite" && m.state === "queued")).toBe(true);
    const everyone = await listPeople(id);
    expect(new Set(queued.map((m) => m.personId))).toEqual(new Set(everyone.map((p) => p.id)));
  });

  it("adds nobody if the invite can't be queued, because they share one transaction", async () => {
    const id = await newEvent("collecting");
    const dropTrigger = async () => {
      await db().execute(sql`drop trigger if exists refuse_outbox on outbox_messages`);
      await db().execute(sql`drop function if exists refuse_outbox()`);
    };
    // A killed run would leave these behind, and the test database outlives the run.
    await dropTrigger();
    await db().execute(sql`
      create function refuse_outbox() returns trigger language plpgsql as
      $$ begin raise exception 'outbox refused'; end $$
    `);
    await db().execute(sql`
      create trigger refuse_outbox before insert on outbox_messages
      for each row execute function refuse_outbox()
    `);
    try {
      await expect(addPeople(id, { text: "48 99999-0001", consent: true }, NOW)).rejects.toThrow();
      expect(await listPeople(id)).toEqual([]);
    } finally {
      await dropTrigger();
    }
  });

  it.each(["closed", "drawn"] as const)("refuses in %s, when the person couldn't answer", async (stage) => {
    const id = await newEvent(stage);
    expect((await addPeople(id, { text: "48 99999-0001", consent: true }, NOW)).ok).toBe(false);
    expect(await listPeople(id)).toEqual([]);
  });

  it("adds and invites one person when the same paste is sent twice at once", async () => {
    const id = await newEvent("collecting");
    await Promise.all(Array.from({ length: 8 }, () => db().execute(sql`select pg_sleep(0.05)`)));

    const results = await Promise.all(
      Array.from({ length: 5 }, () => addPeople(id, { text: "48 99999-0001", consent: true }, NOW)),
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(await listPeople(id)).toHaveLength(1);
    expect(await invites(id)).toHaveLength(1);
  });

  it("reports an Event that doesn't exist", async () => {
    expect((await addPeople(MISSING, { text: "48 99999-0001", consent: true }, NOW)).ok).toBe(false);
  });
});

describe("correctPersonName", () => {
  it("stores a correction that beats the panel name, tidied", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);

    expect((await correctPersonName(id, ana.id, "  Ana   Souza ")).ok).toBe(true);

    expect(await getPerson(id, ana.id)).toMatchObject({ nameOverride: "Ana Souza", panelName: "Ana" });
  });

  it.each(["collecting", "closed", "drawn"] as const)("works in %s", async (stage) => {
    const id = await newEvent();
    const ana = await onePerson(id);
    await db().update(events).set({ stage }).where(eq(events.id, id));
    expect((await correctPersonName(id, ana.id, "Ana Souza")).ok).toBe(true);
  });

  it("clears the correction when left blank", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);
    await correctPersonName(id, ana.id, "Ana Souza");
    expect((await correctPersonName(id, ana.id, "   ")).ok).toBe(true);
    expect((await getPerson(id, ana.id))?.nameOverride).toBeNull();
  });

  it("won't leave someone force-included without a name, since whoever draws them receives it", async () => {
    const id = await newEvent("closed");
    const [person] = await db()
      .insert(people)
      .values({
        eventId: id,
        phone: "5548990001111",
        phoneKey: "554890001111",
        flowToken: "token-included",
        consentAt: NOW,
        override: "include",
        nameOverride: "Tia Rosa",
      })
      .returning();

    expect((await correctPersonName(id, person.id, "   ")).ok).toBe(false);
    expect((await getPerson(id, person.id))?.nameOverride).toBe("Tia Rosa");

    expect((await correctPersonName(id, person.id, "Tia Rosa Lima")).ok).toBe(true);
    expect((await getPerson(id, person.id))?.nameOverride).toBe("Tia Rosa Lima");
  });

  it("won't fall back to the panel name for someone included, since whoever draws them would receive it", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);
    await db().update(people).set({ override: "include", nameOverride: "Aninha" }).where(eq(people.id, ana.id));

    expect((await correctPersonName(id, ana.id, "")).ok).toBe(false);
    expect((await getPerson(id, ana.id))?.nameOverride).toBe("Aninha");
  });

  it("lets a correction clear when someone included answered with their own name", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);
    await db()
      .update(people)
      .set({ override: "include", nameOverride: "Aninha", fullName: "Ana Souza" })
      .where(eq(people.id, ana.id));

    expect((await correctPersonName(id, ana.id, "")).ok).toBe(true);
    expect((await getPerson(id, ana.id))?.nameOverride).toBeNull();
  });

  it("refuses a name too long", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);
    expect((await correctPersonName(id, ana.id, "x".repeat(81))).ok).toBe(false);
  });

  it("can't reach someone in another Event", async () => {
    const id = await newEvent();
    const other = await newEvent();
    const theirs = await onePerson(other);
    expect((await correctPersonName(id, theirs.id, "Invadido")).ok).toBe(false);
    expect((await getPerson(other, theirs.id))?.nameOverride).toBeNull();
    expect(await getPerson(id, theirs.id)).toBeNull();
  });
});

describe("removePerson", () => {
  it("removes someone who hasn't answered, along with their messages", async () => {
    const id = await newEvent("collecting");
    const ana = await onePerson(id);
    const [invite] = await invites(id);
    await db().update(outboxMessages).set({ wamid: "wamid-ana", state: "sent" }).where(eq(outboxMessages.id, invite.id));
    await db().insert(messageStatuses).values([
      { wamid: "wamid-ana", outboxId: invite.id, status: "sent", occurredAt: NOW },
      { wamid: "wamid-ana", outboxId: null, status: "delivered", occurredAt: NOW },
    ]);

    expect((await removePerson(id, ana.id)).ok).toBe(true);

    expect(await listPeople(id)).toEqual([]);
    expect(await invites(id)).toEqual([]);
    expect(await db().select().from(messageStatuses)).toEqual([]);
  });

  it("removes someone who opened the form but didn't finish", async () => {
    const id = await newEvent("collecting");
    const ana = await onePerson(id);
    await db().update(people).set({ openedAt: NOW }).where(eq(people.id, ana.id));
    expect((await removePerson(id, ana.id)).ok).toBe(true);
  });

  it("refuses someone who answered", async () => {
    const id = await newEvent("collecting");
    const ana = await onePerson(id);
    await db().update(people).set({ answerStatus: "participating", answeredAt: NOW }).where(eq(people.id, ana.id));
    expect((await removePerson(id, ana.id)).ok).toBe(false);
    expect(await listPeople(id)).toHaveLength(1);
  });

  it("refuses after the draw, where removing someone is #6's chain repair", async () => {
    const id = await newEvent();
    const ana = await onePerson(id);
    await db().update(events).set({ stage: "drawn" }).where(eq(events.id, id));
    expect((await removePerson(id, ana.id)).ok).toBe(false);
    expect(await listPeople(id)).toHaveLength(1);
  });

  it("can't reach someone in another Event", async () => {
    const id = await newEvent();
    const other = await newEvent();
    const theirs = await onePerson(other);
    expect((await removePerson(id, theirs.id)).ok).toBe(false);
    expect(await listPeople(other)).toHaveLength(1);
  });
});
