import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { listPeopleWithStatus } from "../src/domain/delivery/queries";
import { queueMessage } from "../src/domain/outbox";
import { sendOutboxMessage, settleFailedStatus } from "../src/whatsapp/outbox-worker";
import { getMessagingPause, resumeMessaging } from "../src/whatsapp/pause";
import { handleStatus } from "../src/whatsapp/webhook/handle-status";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const { messageStatuses, outboxMessages } = schema;
const SECONDS = 1000;

describe("sending the outbox through the Graph simulator", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack();
  });
  afterAll(async () => {
    await stack.stop();
    const boss = globalThis.__amigoBoss;
    globalThis.__amigoBoss = undefined;
    if (boss) await (await boss).stop({ graceful: false });
  });
  beforeEach(async () => {
    await resetDatabase();
    stack.simulator.reset();
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
  });
  afterEach(() => vi.unstubAllEnvs());

  async function queuedInvite(values: Parameters<typeof addPerson>[1] = {}) {
    const event = await createEvent({ stage: "collecting" });
    const person = await addPerson(event.id, values);
    const id = await queueMessage(db(), { eventId: event.id, personId: person.id, kind: "invite" });
    return { event, person, id };
  }

  async function row(id: string) {
    const [found] = await db().select().from(outboxMessages).where(eq(outboxMessages.id, id));
    return found;
  }

  async function statusOf(eventId: string, stage: "collecting" = "collecting") {
    const [person] = await listPeopleWithStatus({ id: eventId, stage });
    return person.status;
  }

  async function send(id: string, now?: Date) {
    const outcome = await sendOutboxMessage(id, now);
    await stack.simulator.settled();
    return outcome;
  }

  /** Every webhook reached the real route and passed the real signature check. */
  const expectAllWebhooksAccepted = () => {
    expect(stack.simulator.webhookResponses.every((status) => status === 200)).toBe(true);
  };

  describe("the request", () => {
    it("sends the invite to the person's phone, with the outbox ID and their own Flow token", async () => {
      const deadlineAt = new Date("2026-12-20T21:30:00Z");
      const event = await createEvent({ stage: "collecting", deadlineAt, name: "Natal\nda família" });
      const person = await addPerson(event.id);
      const id = await queueMessage(db(), { eventId: event.id, personId: person.id, kind: "invite" });

      const outcome = await send(id);

      expect(outcome.kind).toBe("sent");
      expect(stack.simulator.sends).toHaveLength(1);
      const [sent] = stack.simulator.sends;
      expect(sent.refused).toBeNull();
      expect(sent.to).toBe(person.phone);
      expect(sent.callbackData).toBe(id);
      expect(sent.template).toMatchObject({
        name: "amigo_secreto_confirmacao_r5",
        language: { code: "pt_BR" },
        components: [
          { type: "header" },
          {
            type: "body",
            parameters: [
              { parameter_name: "evento", text: "Natal da família" },
              { parameter_name: "organizador", text: "Pedro" },
              { parameter_name: "prazo", text: "20/12, 18:30" },
            ],
          },
          { type: "button", parameters: [{ action: { flow_token: person.flowToken } }] },
        ],
      });
      const after = await row(id);
      expect(after.state).toBe("sent");
      expect(after.wamid).toBe(sent.wamid);
      expect(after.attempts).toBe(1);
      expect(after.sentAt).not.toBeNull();
    });

    it("fills a blank deadline", async () => {
      const { id } = await queuedInvite();
      await send(id);
      expect(stack.simulator.sends[0].template).toMatchObject({
        components: [{}, { parameters: [{}, {}, { parameter_name: "prazo", text: "sem prazo definido" }] }, {}],
      });
    });

    it("sends once when two workers race for the same row", async () => {
      const { id } = await queuedInvite();
      stack.simulator.script("silent");
      await Promise.all([send(id), send(id)]);
      expect(stack.simulator.sends).toHaveLength(1);
    });

    it("doesn't send a row twice", async () => {
      const { id } = await queuedInvite();
      await send(id);
      expect((await send(id)).kind).toBe("skipped");
      expect(stack.simulator.sends).toHaveLength(1);
    });

    it("drops an invite for someone who answered while it waited", async () => {
      const { id, event } = await queuedInvite({ answerStatus: "participating" });
      expect((await send(id)).kind).toBe("failed");
      expect(stack.simulator.sends).toHaveLength(0);
      expect((await statusOf(event.id)).label).toBe("Respondeu");
    });

    it("drops an invite for an Event that closed while it waited", async () => {
      const event = await createEvent({ stage: "closed" });
      const person = await addPerson(event.id);
      const id = await queueMessage(db(), { eventId: event.id, personId: person.id, kind: "invite" });

      await send(id);

      expect(stack.simulator.sends).toHaveLength(0);
      expect((await statusOf(event.id)).label).toBe("Não enviado");
    });

    it("leaves everything queued without WhatsApp configuration", async () => {
      const { id } = await queuedInvite();
      vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
      expect((await send(id)).kind).toBe("skipped");
      expect((await row(id)).state).toBe("queued");
      expect(stack.simulator.sends).toHaveLength(0);
    });
  });

  describe("scripted statuses", () => {
    it("goes through sent, delivered and read", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("normal");
      await send(id);
      expectAllWebhooksAccepted();
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("is unbothered by duplicates, and keeps one row per status", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("duplicates");
      await send(id);
      expectAllWebhooksAccepted();
      expect((await statusOf(event.id)).label).toBe("Lido");
      const stored = await db().select().from(messageStatuses).where(eq(messageStatuses.outboxId, id));
      expect(stored.map((status) => status.status).sort()).toEqual(["delivered", "read", "sent"]);
    });

    it("is unbothered by reordering", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("reordered");
      await send(id);
      expectAllWebhooksAccepted();
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("handles statuses that arrive before the send response, without blocking either side", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("status_before_response");

      const outcome = await send(id);

      expect(outcome.kind).toBe("sent");
      expectAllWebhooksAccepted();
      expect((await row(id)).wamid).toBe(stack.simulator.sends[0].wamid);
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("counts read as delivered when delivered was skipped", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("skipped_delivered");
      await send(id);
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("shows a missing read as unknown", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("never_read");
      await send(id);
      expect(await statusOf(event.id)).toMatchObject({ label: "Entregue", detail: "Leitura desconhecida" });
    });

    it("stores a status for a message we don't know, without complaint", async () => {
      await handleStatus({
        id: "wamid.unknown",
        status: "delivered",
        timestamp: "1766000000",
        biz_opaque_callback_data: "not-a-uuid",
      });
      const [stored] = await db().select().from(messageStatuses).where(eq(messageStatuses.wamid, "wamid.unknown"));
      expect(stored.outboxId).toBeNull();
      expect(stored.occurredAt.toISOString()).toBe("2025-12-17T19:33:20.000Z");
    });

    it("keeps a status whose outbox row doesn't exist, since there's no foreign key", async () => {
      const ghost = "00000000-0000-4000-8000-000000000000";
      await handleStatus({ id: "wamid.ghost", status: "sent", timestamp: "1766000000", biz_opaque_callback_data: ghost });
      const [stored] = await db().select().from(messageStatuses).where(eq(messageStatuses.wamid, "wamid.ghost"));
      expect(stored.outboxId).toBe(ghost);
    });

    it("adopts a send whose response was lost instead of sending it again", async () => {
      const { id, event } = await queuedInvite();
      await handleStatus({ id: "wamid.lost", status: "read", timestamp: "1766000000", biz_opaque_callback_data: id });

      expect((await send(id)).kind).toBe("sent");

      expect(stack.simulator.sends).toHaveLength(0);
      expect((await row(id)).wamid).toBe("wamid.lost");
      expect((await statusOf(event.id)).label).toBe("Lido");
    });
  });

  describe("131026", () => {
    it.each(["undeliverable_131026", "undeliverable_131026_refused"] as const)(
      "shows as couldn't deliver and isn't retried (%s)",
      async (scenario) => {
        const { id, event } = await queuedInvite();
        stack.simulator.script(scenario);

        await send(id);

        expect(await statusOf(event.id)).toMatchObject({ label: "Falhou", detail: "Não foi possível entregar" });
        expect(await settleFailedStatus(stack.simulator.sends[0].wamid ?? "none")).toBeNull();
        expect((await send(id)).kind).toBe("skipped");
        expect(stack.simulator.sends).toHaveLength(1);
        expect(await getMessagingPause()).toBeNull();
      },
    );
  });

  describe("131056", () => {
    const later = (seconds: number) => new Date(Date.now() + seconds * SECONDS);

    it("retries a refused send after at least 6 seconds", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("pair_rate_131056_refused");

      const outcome = await send(id);

      expect(outcome).toMatchObject({ kind: "retry" });
      expect(outcome.kind === "retry" && outcome.delayMs).toBeGreaterThanOrEqual(6 * SECONDS);
      expect((await row(id)).state).toBe("queued");
      expect((await statusOf(event.id)).label).toBe("Na fila");

      stack.simulator.script("normal");
      expect((await send(id, later(7))).kind).toBe("sent");
      expect((await statusOf(event.id)).label).toBe("Lido");
      expect(stack.simulator.sends).toHaveLength(2);
    });

    it("requeues a message that failed by webhook, and its retry starts clean", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("pair_rate_131056");

      await send(id);

      const failedOnce = await row(id);
      expect(failedOnce.state).toBe("queued");
      expect(failedOnce.wamid).toBeNull();
      expect((await statusOf(event.id)).label).toBe("Na fila");

      stack.simulator.script("normal");
      expect((await send(id, later(7))).kind).toBe("sent");
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("requeues when the failure outran the send response", async () => {
      const { id } = await queuedInvite();
      stack.simulator.script("pair_rate_131056_before_response");

      const outcome = await send(id);

      expect(outcome).toMatchObject({ kind: "retry" });
      expect((await row(id)).state).toBe("queued");
    });

    it("holds a message to someone who got another less than 6 seconds ago", async () => {
      const first = await queuedInvite();
      const other = await createEvent({ stage: "collecting" });
      const samePhone = await addPerson(other.id, { phone: first.person.phone, phoneKey: first.person.phoneKey });
      const id = await queueMessage(db(), { eventId: other.id, personId: samePhone.id, kind: "invite" });
      stack.simulator.script("silent");
      const now = new Date();
      await send(first.id, now);

      const outcome = await send(id, new Date(now.getTime() + 2 * SECONDS));

      expect(outcome).toEqual({ kind: "retry", delayMs: 4 * SECONDS });
      expect(stack.simulator.sends).toHaveLength(1);
      expect((await row(id)).attempts).toBe(0);
    });

    it("sends one at a time when two messages to the same phone race", async () => {
      const first = await queuedInvite();
      const other = await createEvent({ stage: "collecting" });
      const samePhone = await addPerson(other.id, { phone: first.person.phone, phoneKey: first.person.phoneKey });
      const id = await queueMessage(db(), { eventId: other.id, personId: samePhone.id, kind: "invite" });
      stack.simulator.script("silent", { times: 2 });

      const outcomes = await Promise.all([send(first.id), send(id)]);

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["retry", "sent"]);
      expect(stack.simulator.sends).toHaveLength(1);
    });

    it("gives up after too many attempts and shows the failure", async () => {
      const { id, event } = await queuedInvite();
      await db().update(outboxMessages).set({ attempts: 7 }).where(eq(outboxMessages.id, id));
      stack.simulator.script("pair_rate_131056_refused");

      expect((await send(id)).kind).toBe("failed");

      expect((await row(id)).errorCode).toBe(131056);
      expect(await statusOf(event.id)).toMatchObject({ label: "Falhou", detail: "Não foi possível enviar" });
    });
  });

  describe("global failures", () => {
    it("pauses on a refused send without failing the person", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("flow_throttled_132069_refused");

      expect((await send(id)).kind).toBe("paused");

      expect(await getMessagingPause()).toMatchObject({ code: 132069, category: "flow" });
      expect((await row(id)).state).toBe("queued");
      expect((await statusOf(event.id)).label).toBe("Na fila");
    });

    it("pauses on a failed status and puts the message back in the queue", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("flow_throttled_132069");

      await send(id);

      expect(await getMessagingPause()).toMatchObject({ code: 132069, category: "flow" });
      expect((await row(id)).state).toBe("queued");
      expect((await statusOf(event.id)).label).toBe("Na fila");
    });

    it("pauses when the failure outran the send response", async () => {
      const { id } = await queuedInvite();
      stack.simulator.script({
        response: { ok: true },
        statuses: [{ status: "failed", code: 132069 }],
        beforeResponse: true,
      });

      await send(id);

      expect(await getMessagingPause()).toMatchObject({ code: 132069 });
      expect((await row(id)).state).toBe("queued");
    });

    it("pauses on a rejected token", async () => {
      const { id } = await queuedInvite();
      vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "expired");
      expect((await send(id)).kind).toBe("paused");
      expect(await getMessagingPause()).toMatchObject({ code: 190, category: "auth" });
    });

    it("sends nothing while paused, then everything after resuming", async () => {
      const first = await queuedInvite();
      stack.simulator.script("flow_throttled_132069_refused");
      await send(first.id);
      const second = await queuedInvite();

      expect((await send(second.id)).kind).toBe("paused");
      expect(stack.simulator.sends).toHaveLength(1);

      const queued = await resumeMessaging();
      expect(queued.sort()).toEqual([first.id, second.id].sort());
      expect(await getMessagingPause()).toBeNull();

      expect((await send(first.id)).kind).toBe("sent");
      expect((await send(second.id)).kind).toBe("sent");
    });

    it("pauses again if the problem is still there after resuming", async () => {
      const { id } = await queuedInvite();
      stack.simulator.script("flow_throttled_132069_refused", { times: 2 });
      await send(id);

      await resumeMessaging();
      expect(await getMessagingPause()).toBeNull();

      expect((await send(id)).kind).toBe("paused");
      expect(await getMessagingPause()).toMatchObject({ code: 132069 });
      expect((await row(id)).state).toBe("queued");
    });

    it("doesn't pause again when Meta replays an old failure", async () => {
      const { id } = await queuedInvite();
      stack.simulator.script("flow_throttled_132069");
      await send(id);
      await resumeMessaging();
      const wamid = stack.simulator.sends[0].wamid ?? "";

      await handleStatus({
        id: wamid,
        status: "failed",
        timestamp: "1766000000",
        biz_opaque_callback_data: id,
        errors: [{ code: 132069 }],
      });

      expect(await getMessagingPause()).toBeNull();
    });
  });

  describe("5xx", () => {
    it("retries with a growing delay and then succeeds", async () => {
      const { id, event } = await queuedInvite();
      stack.simulator.script("server_error_5xx", { times: 2 });

      const first = await send(id);
      const second = await send(id);

      expect(first).toMatchObject({ kind: "retry" });
      expect(second).toMatchObject({ kind: "retry" });
      if (first.kind !== "retry" || second.kind !== "retry") throw new Error("expected retries");
      expect(second.delayMs).toBeGreaterThan(first.delayMs);
      expect((await statusOf(event.id)).label).toBe("Na fila");
      expect(await getMessagingPause()).toBeNull();

      expect((await send(id)).kind).toBe("sent");
      expect((await statusOf(event.id)).label).toBe("Lido");
    });

    it("gives up after too many attempts", async () => {
      const { id, event } = await queuedInvite();
      await db().update(outboxMessages).set({ attempts: 7 }).where(eq(outboxMessages.id, id));
      stack.simulator.script("server_error_5xx");

      expect((await send(id)).kind).toBe("failed");
      expect((await statusOf(event.id)).label).toBe("Falhou");
    });

    it("retries when the network fails", async () => {
      const { id } = await queuedInvite();
      vi.stubEnv("GRAPH_BASE_URL", "http://127.0.0.1:9");
      expect(await send(id)).toMatchObject({ kind: "retry" });
    });
  });
});
