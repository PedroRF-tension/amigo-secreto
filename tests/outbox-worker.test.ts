import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { listPeopleWithStatus } from "../src/domain/delivery/queries";
import { sendForm } from "../src/domain/invites";
import { queueMessage } from "../src/domain/outbox";
import { addPeople } from "../src/domain/people/add";
import { getBoss } from "../src/jobs/boss";
import { enqueueOutbox, enqueueQueued, OUTBOX_QUEUE, outboxSweep, startOutboxWorker } from "../src/jobs/outbox";
import { runTick } from "../src/jobs/tick";
import { pauseMessaging, resumeMessaging } from "../src/whatsapp/pause";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const { messageStatuses, outboxMessages } = schema;

/** Runs against the real pg-boss queue and the simulator, like production does. */
describe("outbox worker and sweep", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack({ pairRateWindowMs: 6000 });
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
    await startOutboxWorker(await getBoss());
  });
  afterAll(async () => {
    const boss = await getBoss();
    await boss.stop({ graceful: false });
    globalThis.__amigoBoss = undefined;
    await stack.stop();
    vi.unstubAllEnvs();
  });
  beforeEach(async () => {
    await (await getBoss()).deleteAllJobs(OUTBOX_QUEUE);
    await resetDatabase();
    stack.simulator.reset();
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
  });
  afterEach(() => stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl }));

  const labels = async (event: { id: string; stage: "collecting" }) =>
    (await listPeopleWithStatus(event)).map((person) => person.status.label);

  const eventually = (check: () => Promise<void>, timeout = 15_000) => vi.waitFor(check, { timeout, interval: 200 });

  async function strayInvite() {
    const event = await createEvent({ stage: "collecting" });
    const person = await addPerson(event.id);
    const id = await queueMessage(db(), { eventId: event.id, personId: person.id, kind: "invite" });
    return { event: { id: event.id, stage: "collecting" as const }, id };
  }

  it("delivers everything from sending the form onwards", async () => {
    const event = await createEvent();
    await addPerson(event.id);
    await addPerson(event.id);

    const result = await sendForm(event.id);
    if (!result.ok) throw new Error(result.reason);
    await enqueueOutbox(result.outboxIds);

    await eventually(async () => {
      expect(await labels({ id: event.id, stage: "collecting" })).toEqual(["Lido", "Lido"]);
    });
    expect(stack.simulator.sends).toHaveLength(2);
  });

  it("runs as part of the minute tick", async () => {
    const { event } = await strayInvite();

    await runTick(new Date());

    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
  });

  it("sends a row nobody enqueued, whoever inserted it", async () => {
    const { event } = await strayInvite();

    await outboxSweep.run(new Date());

    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
  });

  it("invites someone added while collecting without waiting for the sweep", async () => {
    const event = await createEvent({ stage: "collecting" });
    const result = await addPeople(event.id, { text: "Ana, 48 99999-0001", consent: true });
    expect(result.ok).toBe(true);

    await enqueueQueued();

    await eventually(async () => {
      expect(await labels({ id: event.id, stage: "collecting" })).toEqual(["Lido"]);
    });
  });

  it("doesn't send twice when the sweep and the send race", async () => {
    const { event, id } = await strayInvite();

    await enqueueOutbox([id]);
    await outboxSweep.run(new Date());
    await outboxSweep.run(new Date());

    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
    expect(stack.simulator.sends).toHaveLength(1);
  });

  it("retries a 131056 by itself after the delay", async () => {
    const { event, id } = await strayInvite();
    stack.simulator.script("pair_rate_131056_refused");
    stack.simulator.script("normal");

    await enqueueOutbox([id]);

    await eventually(async () => expect(stack.simulator.sends).toHaveLength(1));
    expect(await labels(event)).toEqual(["Na fila"]);
    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
    expect(stack.simulator.sends).toHaveLength(2);
  }, 30_000);

  it("retries a 131056 that came by webhook, and the sweep doesn't jump the delay", async () => {
    const { event, id } = await strayInvite();
    stack.simulator.script("pair_rate_131056");
    stack.simulator.script("normal");

    await enqueueOutbox([id]);
    await eventually(async () => expect(await labels(event)).toEqual(["Na fila"]));
    await eventually(async () => expect(stack.simulator.sends).toHaveLength(1));
    await outboxSweep.run(new Date());

    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
    expect(stack.simulator.sends.filter((send) => send.refused)).toEqual([]);
    expect(stack.simulator.sends).toHaveLength(2);
  }, 30_000);

  it("settles a failed status that a crash left unhandled", async () => {
    const { event, id } = await strayInvite();
    const wamid = "wamid.crashed";
    await db().update(outboxMessages).set({ state: "sent", wamid, sentAt: new Date(Date.now() - 60_000) }).where(eq(outboxMessages.id, id));
    await db().insert(messageStatuses).values({
      wamid,
      outboxId: id,
      status: "failed",
      errorCode: 131056,
      occurredAt: new Date(),
    });

    await outboxSweep.run(new Date());

    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
  });

  it("enqueues nothing while paused, and resuming sends what waited", async () => {
    const { event } = await strayInvite();
    await pauseMessaging(db(), 132069, "flow");

    await outboxSweep.run(new Date());
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(stack.simulator.sends).toHaveLength(0);

    await enqueueOutbox(await resumeMessaging());
    await eventually(async () => expect(await labels(event)).toEqual(["Lido"]));
  });

  it("enqueues nothing without WhatsApp configuration", async () => {
    await strayInvite();
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");

    await outboxSweep.run(new Date());
    await new Promise((resolve) => setTimeout(resolve, 1500));

    expect(stack.simulator.sends).toHaveLength(0);
  });
});
