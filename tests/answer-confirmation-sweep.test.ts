import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { runTick } from "../src/jobs/tick";
import { renderTemplate, type TemplateMessage } from "../src/whatsapp/templates";
import { getMessagingPause, pauseMessaging, resumeMessaging } from "../src/whatsapp/pause";
import { handleInbound } from "../src/whatsapp/webhook/handle-inbound";
import type { WebhookMessage } from "../src/whatsapp/webhook/payload";
import { resetDatabase } from "./helpers/db";
import { addPerson, collectingEvent, readPerson, setStage } from "./helpers/flow-fixture";
import { stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const { messageStatuses, people } = schema;

const NOW = new Date("2026-12-10T12:00:00Z");
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

/** Runs the real list of sweeps, so this also proves the sweep is on it. */
const tick = (now = NOW) => runTick(now);

const replyFor = (token: string): WebhookMessage => ({
  id: "wamid.late-reply",
  from: "5548999990001",
  type: "interactive",
  interactive: { type: "nfm_reply", nfm_reply: { response_json: JSON.stringify({ flow_token: token }) } },
});

describe("confirming an Answer whose reply never came", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack();
  });
  afterAll(() => stack.stop());
  beforeEach(async () => {
    await resetDatabase();
    stack.simulator.reset();
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
  });
  afterEach(async () => {
    await stack.simulator.settled();
    vi.unstubAllEnvs();
  });

  async function answered(minutes: number, values: Partial<typeof people.$inferInsert> = {}) {
    const { event, person } = await collectingEvent();
    await db()
      .update(people)
      .set({ answerStatus: "participating", answeredAt: minutesAgo(minutes), ...values })
      .where(eq(people.id, person.id));
    return { event, person };
  }

  it("sends the template, naming the Event, once 5 minutes have passed", async () => {
    const { event, person } = await answered(6);
    await tick();

    expect(stack.simulator.sends).toHaveLength(1);
    const [send] = stack.simulator.sends;
    expect(send).toMatchObject({ to: person.phone, refused: null, template: { name: "amigo_secreto_recebida" } });
    expect(renderTemplate(send.template as TemplateMessage)).toBe(
      `*Resposta recebida*\n\n✅ Sua resposta para o amigo secreto *${event.name}* foi registrada.\n\n_Avisaremos por aqui quando o sorteio for feito._\n\nMensagem automática do amigo secreto`,
    );
    expect((await readPerson(person.id)).confirmationSentAt).toEqual(NOW);
  });

  it("still gives the reply time to arrive at exactly 5 minutes", async () => {
    const { person } = await answered(5);
    await tick();

    expect(stack.simulator.sends).toEqual([]);
    expect((await readPerson(person.id)).confirmationSentAt).toBeNull();
  });

  it("sends only once across ticks", async () => {
    await answered(6);
    await tick();
    await tick(new Date(NOW.getTime() + 60_000));
    expect(stack.simulator.sends).toHaveLength(1);
  });

  it("sends only once when two ticks race", async () => {
    await answered(6);
    await Promise.all([tick(), tick()]);
    expect(stack.simulator.sends).toHaveLength(1);
  });

  it("leaves alone someone whose reply already confirmed them", async () => {
    await answered(6, { confirmationSentAt: minutesAgo(5) });
    await tick();
    expect(stack.simulator.sends).toEqual([]);
  });

  it("doesn't message again when the reply comes after the template", async () => {
    const { person } = await answered(6);
    await tick();
    await handleInbound(replyFor(person.flowToken), []);

    expect(stack.simulator.sends).toHaveLength(1);
    expect(stack.simulator.texts).toEqual([]);
  });

  it("doesn't message again when the template comes after the reply", async () => {
    const { person } = await answered(6);
    await handleInbound(replyFor(person.flowToken), []);
    await tick();

    expect(stack.simulator.texts).toHaveLength(1);
    expect(stack.simulator.sends).toEqual([]);
  });

  it("confirms on a closed Event, where the draw is still to come", async () => {
    const { event } = await answered(6);
    await setStage(event.id, "closed");
    await tick();
    expect(stack.simulator.sends).toHaveLength(1);
  });

  it("stays quiet after the draw, when the wording would be false, and doesn't claim", async () => {
    const { event, person } = await answered(6);
    await setStage(event.id, "drawn");
    await tick();

    expect(stack.simulator.sends).toEqual([]);
    expect((await readPerson(person.id)).confirmationSentAt).toBeNull();
  });

  it("stays quiet with someone excluded, who won't hear about the draw either", async () => {
    await answered(6, { override: "exclude" });
    await tick();
    expect(stack.simulator.sends).toEqual([]);
  });

  it("leaves alone someone force-included who never answered", async () => {
    const { event } = await collectingEvent();
    const person = await addPerson(event.id, { override: "include", openedAt: minutesAgo(60) });
    await tick();

    expect(stack.simulator.sends).toEqual([]);
    expect((await readPerson(person.id)).confirmationSentAt).toBeNull();
  });

  it("confirms someone force-included who did answer", async () => {
    await answered(6, { override: "include" });
    await tick();
    expect(stack.simulator.sends).toHaveLength(1);
  });

  it("doesn't claim anything when WhatsApp isn't configured", async () => {
    const { person } = await answered(6);
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
    await tick();

    expect(stack.simulator.sends).toEqual([]);
    expect((await readPerson(person.id)).confirmationSentAt).toBeNull();
  });

  it("doesn't claim anything while messaging is paused, and goes out after the resume", async () => {
    const { person } = await answered(6);
    await pauseMessaging(db(), 190, "auth");
    await tick();

    expect(stack.simulator.sends).toEqual([]);
    expect((await readPerson(person.id)).confirmationSentAt).toBeNull();

    await resumeMessaging();
    await tick(new Date(NOW.getTime() + 60_000));
    expect(stack.simulator.sends).toHaveLength(1);
  });

  describe("when the send fails", () => {
    let error: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      error = vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => error.mockRestore());

    it("logs the code and nothing about the person, and doesn't try again", async () => {
      const { person } = await answered(6);
      stack.simulator.script("undeliverable_131026_refused");
      await tick();
      await tick(new Date(NOW.getTime() + 60_000));

      expect(stack.simulator.sends).toHaveLength(1);
      const logged = JSON.stringify(error.mock.calls);
      expect(logged).toContain("131026");
      expect(logged).not.toContain(person.phone);
      expect(logged).not.toContain(person.flowToken);
    });

    it("stops for this tick, so a problem with every send can't use up everyone's only attempt", async () => {
      const first = await answered(7);
      const second = await answered(6);
      stack.simulator.script("flow_throttled_132069_refused");
      await tick();

      expect(stack.simulator.sends.map((send) => send.to)).toEqual([first.person.phone]);
      expect((await readPerson(second.person.id)).confirmationSentAt).toBeNull();

      await tick(new Date(NOW.getTime() + 60_000));
      expect(stack.simulator.sends.map((send) => send.to)).toEqual([first.person.phone, second.person.phone]);
    });

    it("logs a database failure without its query, which holds the person's token", async () => {
      const { person } = await answered(6);
      await db().execute(sql`
        create function refuse_claim() returns trigger language plpgsql as
        $$ begin raise exception 'database is down'; end $$
      `);
      await db().execute(sql`create trigger refuse_claim before update on people for each row execute function refuse_claim()`);
      try {
        await tick();
      } finally {
        await db().execute(sql`drop trigger refuse_claim on people`);
        await db().execute(sql`drop function refuse_claim`);
      }

      const logged = JSON.stringify(error.mock.calls);
      expect(logged).toContain("P0001");
      expect(logged).not.toContain(person.flowToken);
      expect(logged).not.toContain("Failed query");
      expect(stack.simulator.sends).toEqual([]);
    });
  });

  it("isn't tied to the outbox when its delivery statuses come back", async () => {
    await answered(6);
    stack.simulator.script("flow_throttled_132069");
    await tick();
    await stack.simulator.settled();

    const statuses = await db().select().from(messageStatuses);
    expect(statuses).toMatchObject([{ status: "failed", outboxId: null }]);
    // A failed status on a message outside the outbox has nothing to requeue, so it can't pause the campaign.
    expect(await getMessagingPause()).toBeNull();
  });
});
