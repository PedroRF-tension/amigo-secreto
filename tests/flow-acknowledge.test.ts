import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { handleInbound } from "../src/whatsapp/webhook/handle-inbound";
import type { WebhookContact, WebhookMessage } from "../src/whatsapp/webhook/payload";
import { resetDatabase } from "./helpers/db";
import { collectingEvent, setStage } from "./helpers/flow-fixture";
import { stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const CONTACT: WebhookContact = { wa_id: "5548999990001", profile: { name: "Aninha" } };

const replyFor = (token: string, id = "wamid.reply"): WebhookMessage => ({
  id,
  from: "5548999990001",
  type: "interactive",
  interactive: { type: "nfm_reply", nfm_reply: { response_json: JSON.stringify({ flow_token: token }) } },
});

async function answered() {
  const { event, person } = await collectingEvent();
  await db().update(schema.people).set({ answerStatus: "participating" }).where(eq(schema.people.id, person.id));
  return { event, person };
}

describe("acknowledging a Flow reply", () => {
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
  afterEach(() => vi.unstubAllEnvs());

  it("marks the reply as read and confirms the answer, naming the Event", async () => {
    const { event, person } = await answered();
    await handleInbound(replyFor(person.flowToken), [CONTACT]);

    expect(stack.simulator.reads).toEqual(["wamid.reply"]);
    expect(stack.simulator.texts).toHaveLength(1);
    expect(stack.simulator.texts[0].to).toBe(person.phone);
    expect(stack.simulator.texts[0].body).toContain(event.name);
  });

  it("confirms only once when Meta replays the webhook", async () => {
    const { person } = await answered();
    const reply = replyFor(person.flowToken);
    await handleInbound(reply, [CONTACT]);
    await handleInbound(reply, [CONTACT]);
    await handleInbound(reply, [CONTACT]);

    expect(stack.simulator.texts).toHaveLength(1);
  });

  it("confirms only once when two replays race", async () => {
    const { person } = await answered();
    const reply = replyFor(person.flowToken);
    await Promise.all([handleInbound(reply, [CONTACT]), handleInbound(reply, [CONTACT]), handleInbound(reply, [CONTACT])]);

    expect(stack.simulator.texts).toHaveLength(1);
  });

  it("doesn't confirm a notice being closed, because no answer was given", async () => {
    const { event, person } = await collectingEvent();
    await setStage(event.id, "closed");
    await handleInbound(replyFor(person.flowToken, "wamid.notice"), [CONTACT]);

    expect(stack.simulator.reads).toEqual(["wamid.notice"]);
    expect(stack.simulator.texts).toEqual([]);
  });

  it("doesn't confirm again when someone who answered reopens the form and closes the notice", async () => {
    const { person } = await answered();
    await handleInbound(replyFor(person.flowToken, "wamid.answer"), [CONTACT]);
    await handleInbound(replyFor(person.flowToken, "wamid.notice"), [CONTACT]);

    expect(stack.simulator.reads).toEqual(["wamid.answer", "wamid.notice"]);
    expect(stack.simulator.texts).toHaveLength(1);
  });

  it("does nothing for a token it doesn't know", async () => {
    await handleInbound(replyFor("no-such-token"), [CONTACT]);
    expect(stack.simulator.texts).toEqual([]);
  });

  it("never makes Meta retry the webhook when Graph is down", async () => {
    const { person } = await answered();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    stubWhatsappEnv({ graphBaseUrl: "http://127.0.0.1:9/v26.0" });

    await expect(handleInbound(replyFor(person.flowToken), [CONTACT])).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("keeps the person's words out of the logs when Graph fails", async () => {
    const { person } = await answered();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    stubWhatsappEnv({ graphBaseUrl: "http://127.0.0.1:9/v26.0" });

    await handleInbound(replyFor(person.flowToken), [CONTACT]);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(person.phone);
    expect(logged).not.toContain("Aninha");
    error.mockRestore();
  });
});
