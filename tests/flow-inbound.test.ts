import { beforeEach, describe, expect, it } from "vitest";
import { handleInbound } from "../src/whatsapp/webhook/handle-inbound";
import type { WebhookContact, WebhookMessage } from "../src/whatsapp/webhook/payload";
import { resetDatabase } from "./helpers/db";
import { collectingEvent, readPerson } from "./helpers/flow-fixture";

const CONTACT: WebhookContact = { wa_id: "5548999990001", user_id: "BR.123", profile: { name: "Aninha" } };

function nfmReply(responseJson: string, overrides: Partial<WebhookMessage> = {}): WebhookMessage {
  return {
    id: "wamid.1",
    from: "5548999990001",
    from_user_id: "BR.123",
    type: "interactive",
    interactive: { type: "nfm_reply", nfm_reply: { response_json: responseJson } },
    ...overrides,
  };
}

const replyFor = (token: string, extra: object = {}) => nfmReply(JSON.stringify({ flow_token: token, ...extra }));

describe("handleInbound", () => {
  beforeEach(resetDatabase);

  it("captures wa_id, the business-scoped ID and the profile name", async () => {
    const { person } = await collectingEvent();
    await handleInbound(replyFor(person.flowToken), [CONTACT]);
    expect(await readPerson(person.id)).toMatchObject({
      waId: "5548999990001",
      businessScopedId: "BR.123",
      profileName: "Aninha",
    });
  });

  it("never changes answer state, whatever the reply carries", async () => {
    const { person, variations } = await collectingEvent();
    const before = await readPerson(person.id);
    await handleInbound(
      replyFor(person.flowToken, { name: "Outra", ticks: [variations[0].id], answer_status: "participating" }),
      [CONTACT],
    );
    const after = await readPerson(person.id);
    expect(after).toMatchObject({
      answerStatus: "none",
      answeredAt: null,
      fullName: null,
      observation: null,
      priceVoteId: null,
      openedAt: null,
      votes: [],
    });
    expect({ ...after, waId: null, businessScopedId: null, profileName: null }).toEqual(before);
  });

  it("is harmless when duplicated or replayed", async () => {
    const { person } = await collectingEvent();
    const reply = replyFor(person.flowToken);
    await handleInbound(reply, [CONTACT]);
    const first = await readPerson(person.id);
    await handleInbound(reply, [CONTACT]);
    await handleInbound(reply, [CONTACT]);
    expect(await readPerson(person.id)).toEqual(first);
  });

  it("keeps what it already knows when a later reply leaves a field out", async () => {
    const { person } = await collectingEvent();
    await handleInbound(replyFor(person.flowToken), [CONTACT]);
    const message = nfmReply(JSON.stringify({ flow_token: person.flowToken }), {
      from: undefined,
      from_user_id: "BR.123",
    });
    await handleInbound(message, [{ user_id: "BR.123" }]);
    expect(await readPerson(person.id)).toMatchObject({ waId: "5548999990001", profileName: "Aninha" });
  });

  it("works when a username hides the phone number", async () => {
    const { person } = await collectingEvent();
    const message = nfmReply(JSON.stringify({ flow_token: person.flowToken }), { from: undefined });
    await handleInbound(message, [{ user_id: "BR.123", profile: { name: "Aninha" } }]);
    expect(await readPerson(person.id)).toMatchObject({ waId: null, businessScopedId: "BR.123", profileName: "Aninha" });
  });

  it.each([
    ["an unknown token", (t: string) => replyFor(`${t}-outro`)],
    ["a reply with no token", () => nfmReply("{}")],
    ["a reply that isn't JSON", () => nfmReply("{não é json")],
    ["a JSON reply that isn't an object", () => nfmReply('"texto"')],
    ["a text message", (t: string) => ({ ...replyFor(t), type: "text", interactive: undefined })],
    ["another interactive reply", (t: string) => nfmReply(JSON.stringify({ flow_token: t }), { interactive: { type: "button_reply" } })],
  ])("ignores %s", async (_name, build) => {
    const { person } = await collectingEvent();
    await handleInbound(build(person.flowToken), [CONTACT]);
    expect(await readPerson(person.id)).toMatchObject({ waId: null, businessScopedId: null, profileName: null });
  });
});
