import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { checkSend } from "../dev/simulator/graph/check-send";
import { db, schema } from "../src/db";
import { addPeople } from "../src/domain/people/add";
import { disableJoinLink, enableJoinLink, joinByMessage, pruneInboundMessages, type JoinMessage } from "../src/domain/people/join";
import { joinMessageText } from "../src/domain/people/join-code";
import { enqueueOutbox } from "../src/jobs/outbox";
import { interactiveFlow, flowInviteMessage } from "../src/whatsapp/flow-message";
import { sendOutboxMessage } from "../src/whatsapp/outbox-worker";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

// The webhook nudges the real queue; here the test sends the row itself.
vi.mock("../src/jobs/outbox", async (original) => ({
  ...(await original<typeof import("../src/jobs/outbox")>()),
  enqueueOutbox: vi.fn(async () => {}),
}));

const { events, inboundMessages, outboxMessages, people } = schema;

const NOW = new Date("2026-11-30T12:00:00Z");
/** The owner's number as `wa_id` gives it, without the 9th digit (docs/adr/0005). */
const WA_ID = "554899990001";

let wamids = 0;
const message = (code: string, values: Partial<JoinMessage> = {}): JoinMessage => ({
  wamid: `wamid.in.${++wamids}`,
  code,
  waId: WA_ID,
  profileName: "Ana 🎄",
  receivedAt: NOW,
  ...values,
});

async function eventWithLink(stage: "draft" | "collecting" | "closed" | "drawn" = "collecting") {
  const event = await createEvent({ stage: "draft" });
  const enabled = await enableJoinLink(event.id);
  if (!enabled.ok) throw new Error(enabled.error);
  if (stage !== "draft") await db().update(events).set({ stage }).where(eq(events.id, event.id));
  return { ...event, code: enabled.code };
}

const peopleOf = (eventId: string) => db().select().from(people).where(eq(people.eventId, eventId));
const outboxOf = (eventId: string) => db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId));

describe("joinByMessage", () => {
  beforeEach(resetDatabase);

  it("opens a draft's form on the first join, inviting the sender at once and everyone already listed", async () => {
    const event = await eventWithLink("draft");
    const pasted = await addPerson(event.id);
    const excluded = await addPerson(event.id, { override: "exclude" });
    const outcome = await joinByMessage(message(event.code));

    const [stage] = await db().select({ stage: events.stage, invitesSentAt: events.invitesSentAt }).from(events).where(eq(events.id, event.id));
    expect(stage).toEqual({ stage: "collecting", invitesSentAt: NOW });
    const joiner = (await peopleOf(event.id)).find((person) => person.phone === WA_ID);
    expect(joiner).toMatchObject({ phoneKey: WA_ID, panelName: "Ana 🎄", consentAt: NOW, fullName: null });

    const rows = await outboxOf(event.id);
    const theirs = rows.find((row) => row.personId === joiner?.id);
    expect(rows.map((row) => row.personId).sort()).toEqual([joiner?.id, pasted.id].sort());
    expect(rows.find((row) => row.personId === pasted.id)?.windowOpenedAt).toBeNull();
    expect(rows.some((row) => row.personId === excluded.id)).toBe(false);
    expect(theirs?.windowOpenedAt).toEqual(NOW);
    expect(outcome).toMatchObject({ kind: "invited", event: { name: event.name, organizerName: "Pedro" } });
    if (outcome.kind !== "invited") throw new Error(outcome.kind);
    expect(outcome.outboxIds[0]).toBe(theirs?.id);
    expect(outcome.outboxIds).toHaveLength(2);
  });

  it("won't open a draft whose deadline has passed", async () => {
    const event = await eventWithLink("draft");
    await db().update(events).set({ deadlineAt: new Date(NOW.getTime() - 60_000) }).where(eq(events.id, event.id));
    expect((await joinByMessage(message(event.code))).kind).toBe("closed");
    const [stage] = await db().select({ stage: events.stage }).from(events).where(eq(events.id, event.id));
    expect(stage.stage).toBe("draft");
    expect(await outboxOf(event.id)).toEqual([]);
  });

  it("queues an invite inside the window their message opened while the form is open", async () => {
    const event = await eventWithLink("collecting");
    const outcome = await joinByMessage(message(event.code));

    const [invite] = await outboxOf(event.id);
    expect(outcome).toEqual({ kind: "invited", outboxIds: [invite.id], event: { name: event.name, organizerName: "Pedro" } });
    expect(invite).toMatchObject({ kind: "invite", state: "queued", windowOpenedAt: NOW });
  });

  it("finds someone the admin added with the 9th digit, instead of adding them twice", async () => {
    const event = await eventWithLink("draft");
    const pasted = await addPeople(event.id, { text: "48 99999-0001", consent: true }, NOW);
    expect(pasted.ok).toBe(true);

    const outcome = await joinByMessage(message(event.code));
    const everyone = await peopleOf(event.id);
    expect(everyone).toHaveLength(1);
    expect(everyone[0].phone).toBe("5548999990001");
    expect(everyone[0].panelName).toBeNull();
    expect(outcome.kind).toBe("invited");
  });

  it("sends a still-queued invite inside the window rather than queueing a second", async () => {
    const event = await eventWithLink("collecting");
    const person = await addPerson(event.id, { phone: WA_ID, phoneKey: WA_ID });
    const [queued] = await db().insert(outboxMessages).values({ eventId: event.id, personId: person.id, kind: "invite" }).returning();

    const outcome = await joinByMessage(message(event.code));
    expect(outcome).toMatchObject({ kind: "invited", outboxIds: [queued.id] });
    const rows = await outboxOf(event.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].windowOpenedAt).toEqual(NOW);
  });

  it("invites again someone who lost their invite and hasn't answered", async () => {
    const event = await eventWithLink("collecting");
    const person = await addPerson(event.id, { phone: WA_ID, phoneKey: WA_ID });
    await db().insert(outboxMessages).values({ eventId: event.id, personId: person.id, kind: "invite", state: "sent" });

    expect((await joinByMessage(message(event.code))).kind).toBe("invited");
    expect(await outboxOf(event.id)).toHaveLength(2);
  });

  it.each([
    ["answered", { answerStatus: "participating" as const }],
    ["excluded", { override: "exclude" as const }],
  ])("queues nothing for someone already %s", async (kind, values) => {
    const event = await eventWithLink("collecting");
    await addPerson(event.id, { phone: WA_ID, phoneKey: WA_ID, ...values });
    expect((await joinByMessage(message(event.code))).kind).toBe(kind);
    expect(await outboxOf(event.id)).toEqual([]);
  });

  it.each(["closed", "drawn"] as const)("adds nobody once the Event is %s", async (stage) => {
    const event = await eventWithLink(stage);
    expect((await joinByMessage(message(event.code))).kind).toBe(stage);
    expect(await peopleOf(event.id)).toEqual([]);
  });

  it("calls a code inactive once the link is off or replaced", async () => {
    const event = await eventWithLink("collecting");
    const replaced = await enableJoinLink(event.id);
    if (!replaced.ok) throw new Error(replaced.error);
    expect(replaced.code).not.toBe(event.code);
    expect((await joinByMessage(message(event.code))).kind).toBe("inactive");

    await disableJoinLink(event.id);
    expect((await joinByMessage(message(replaced.code))).kind).toBe("inactive");
    expect((await joinByMessage(message("ZZZZZZ"))).kind).toBe("inactive");
    expect(await peopleOf(event.id)).toEqual([]);
  });

  it("handles a message Meta redelivers only once", async () => {
    const event = await eventWithLink("collecting");
    const first = message(event.code);
    expect((await joinByMessage(first)).kind).toBe("invited");
    expect(await joinByMessage(first)).toEqual({ kind: "ignored" });
    expect(await peopleOf(event.id)).toHaveLength(1);
    expect(await outboxOf(event.id)).toHaveLength(1);
  });

  it("won't turn the link on after the form closes", async () => {
    const event = await createEvent({ stage: "closed" });
    expect((await enableJoinLink(event.id)).ok).toBe(false);
  });

  it("forgets handled messages after 8 days", async () => {
    await db().insert(inboundMessages).values([
      { wamid: "old", receivedAt: new Date(NOW.getTime() - 9 * 86_400_000) },
      { wamid: "recent", receivedAt: new Date(NOW.getTime() - 86_400_000) },
    ]);
    await pruneInboundMessages(NOW);
    expect((await db().select().from(inboundMessages)).map((row) => row.wamid)).toEqual(["recent"]);
  });
});

describe("the interactive Flow message", () => {
  it("passes the simulator's check of Meta's shape", () => {
    const flow = flowInviteMessage({ name: "Natal", organizerName: "Pedro" }, { flowToken: "token" });
    const body = {
      messaging_product: "whatsapp",
      to: WA_ID,
      type: "interactive",
      interactive: interactiveFlow(flow, "123"),
    };
    expect(checkSend(body)).toBeNull();
    expect(checkSend({ ...body, interactive: { ...body.interactive, action: { name: "flow", parameters: {} } } })).not.toBeNull();
  });
});

/** The whole path: the webhook route, the outbox worker and the simulator, over HTTP. */
describe("joining through WhatsApp", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack();
  });
  afterAll(async () => {
    await stack.stop();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    await resetDatabase();
    stack.simulator.reset();
    vi.mocked(enqueueOutbox).mockClear();
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
  });

  it("adds the sender and sends the Form as a free interactive message", async () => {
    const event = await eventWithLink("collecting");
    const { status } = await stack.simulator.inbound({ from: WA_ID, body: joinMessageText(event.name, event.code), name: "Ana" });
    expect(status).toBe(200);

    const [person] = await peopleOf(event.id);
    const [invite] = await outboxOf(event.id);
    expect(person.panelName).toBe("Ana");
    expect(enqueueOutbox).toHaveBeenCalledWith([invite.id]);
    expect(stack.simulator.reads).toHaveLength(1);
    expect(stack.simulator.texts).toEqual([]);

    expect((await sendOutboxMessage(invite.id)).kind).toBe("sent");
    const [send] = stack.simulator.sends;
    expect(send.refused).toBeNull();
    expect(send.callbackData).toBe(invite.id);
    expect(send.interactive).toMatchObject({
      type: "flow",
      action: { parameters: { flow_token: person.flowToken, flow_id: "test-flow", flow_action: "data_exchange" } },
    });
  });

  it("sends the Form at once to someone joining a draft, without the admin", async () => {
    const event = await eventWithLink("draft");
    await stack.simulator.inbound({ from: WA_ID, body: `#${event.code}` });
    expect(stack.simulator.texts).toEqual([]);

    const [invite] = await outboxOf(event.id);
    expect((await sendOutboxMessage(invite.id)).kind).toBe("sent");
    expect(stack.simulator.sends[0].interactive).toMatchObject({ type: "flow" });
  });

  it("tells someone joining after the form closed to talk to the organizer", async () => {
    const event = await eventWithLink("closed");
    await stack.simulator.inbound({ from: WA_ID, body: `#${event.code}` });
    expect(stack.simulator.texts).toHaveLength(1);
    expect(stack.simulator.texts[0]).toMatchObject({ to: WA_ID });
    expect(stack.simulator.texts[0].body).toContain("foram encerradas");
  });

  it("answers an old link's message, and ignores ordinary messages", async () => {
    await stack.simulator.inbound({ from: WA_ID, body: "#ZZZZZZ" });
    await stack.simulator.inbound({ from: WA_ID, body: "Oi!" });
    expect(stack.simulator.texts.map((text) => text.body)).toEqual([
      "Este link de entrada não está mais ativo. Peça um novo a quem organiza o amigo secreto.",
    ]);
  });

  it("answers a redelivered message only once", async () => {
    const event = await eventWithLink("closed");
    const first = await stack.simulator.inbound({ from: WA_ID, body: `#${event.code}` });
    await stack.simulator.inbound({ from: WA_ID, body: `#${event.code}` }, first.wamid);
    expect(stack.simulator.texts).toHaveLength(1);
  });

  it("falls back to the template once the window has closed", async () => {
    const event = await eventWithLink("collecting");
    const person = await addPerson(event.id);
    const [invite] = await db()
      .insert(outboxMessages)
      .values({ eventId: event.id, personId: person.id, kind: "invite", windowOpenedAt: new Date(Date.now() - 24 * 3_600_000) })
      .returning();

    expect((await sendOutboxMessage(invite.id)).kind).toBe("sent");
    expect(stack.simulator.sends[0].interactive).toBeUndefined();
    expect(stack.simulator.sends[0].template).toMatchObject({ name: "amigo_secreto_confirmacao_r5" });
  });

  it("is refused by the simulator, like Meta, outside the service window", async () => {
    const event = await eventWithLink("collecting");
    const person = await addPerson(event.id);
    const [invite] = await db()
      .insert(outboxMessages)
      .values({ eventId: event.id, personId: person.id, kind: "invite", windowOpenedAt: new Date() })
      .returning();

    await sendOutboxMessage(invite.id);
    expect(stack.simulator.sends[0].refused?.code).toBe(131047);
  });
});
