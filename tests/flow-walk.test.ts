import { generateKeyPairSync } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowJson } from "../dev/simulator/flow/lint";
import { FLOW_PATH, FlowSession, pingEndpoint, type Phone, type SessionDeps } from "../dev/simulator/flow/session";
import { POST as flowRoute } from "../src/app/api/whatsapp/flow/route";
import { POST as webhookRoute } from "../src/app/api/whatsapp/webhook/route";
import published from "../src/whatsapp/flow/flow.json";
import { resetDatabase } from "./helpers/db";
import { collectingEvent, readPerson, setStage } from "./helpers/flow-fixture";

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const SECRET = "app-secret";
const PHONE: Phone = { waId: "5548999990001", businessScopedId: "BR.42", profileName: "Aninha" };

/** The real routes, with nothing between them and the simulator's phone. */
const deps: SessionDeps = {
  flow: published as unknown as FlowJson,
  publicKeyPem: publicKey,
  appSecret: SECRET,
  phoneNumberId: "ours",
  async post(path, body, signature) {
    const route = path === FLOW_PATH ? flowRoute : webhookRoute;
    const response = await route(
      new NextRequest(`http://localhost${path}`, { method: "POST", body, headers: { "x-hub-signature-256": signature } }),
    );
    return { status: response.status, text: await response.text() };
  },
};

const phoneFor = (token: string) => new FlowSession(deps, token, PHONE);

describe("walking the Flow through the real routes", () => {
  beforeEach(async () => {
    await resetDatabase();
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "ours");
    vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
    vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "verify");
    vi.stubEnv("WHATSAPP_FLOW_ID", "flow");
    vi.stubEnv("WHATSAPP_FLOW_PRIVATE_KEY_BASE64", Buffer.from(privateKey).toString("base64"));
    // Nothing listens here. A Flow reply now triggers Graph calls, and tests must never reach real Meta.
    vi.stubEnv("GRAPH_BASE_URL", "http://127.0.0.1:9/v26.0");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("answers Meta's health check", async () => {
    const { status, response, problems } = await pingEndpoint(deps);
    expect(status).toBe(200);
    expect(response).toEqual({ data: { status: "active" } });
    expect(problems).toEqual([]);
  });

  it("walks NAME, VARIATIONS, PRICE_RANGE and OBSERVATION to SUCCESS, and the Answer is committed before any nfm_reply", async () => {
    const { person, variations, priceRanges } = await collectingEvent();
    const phone = phoneFor(person.flowToken);

    await phone.open();
    expect(phone.screen?.id).toBe("NAME");
    expect((await readPerson(person.id)).openedAt).toBeInstanceOf(Date);

    await phone.submit({ name: "Ana Souza" });
    expect(phone.screen?.id).toBe("VARIATIONS");
    await phone.submit({ ticks: [variations[1].id] });
    expect(phone.screen?.id).toBe("PRICE_RANGE");
    await phone.submit({ price_range: priceRanges[1].id });
    expect(phone.screen?.id).toBe("OBSERVATION");
    expect(phone.data).toMatchObject({
      name: "Ana Souza",
      ticked_labels: variations[1].label,
      ticks_consequence: "Você marcou 1 de 2. Se vencer outra, você fica de fora desta rodada.",
      price_label: priceRanges[1].label,
      progress: "Passo 4 de 4",
    });
    expect((await readPerson(person.id)).answerStatus).toBe("none");

    await phone.submit({ observation: "Alergia a amendoim" }, { emitReply: false });
    expect(phone.ended).toBe(true);
    expect(phone.problems).toEqual([]);

    const saved = await readPerson(person.id);
    expect(saved).toMatchObject({
      answerStatus: "participating",
      fullName: "Ana Souza",
      observation: "Alergia a amendoim",
      priceVoteId: priceRanges[1].id,
      votes: [variations[1].id],
      waId: null,
    });
    expect(phone.log.flatMap((entry) => entry.problems)).toEqual([]);
  });

  it("skips PRICE_RANGE when there is only one Price Range", async () => {
    const { person, variations, priceRanges } = await collectingEvent({ priceRanges: 1 });
    const phone = phoneFor(person.flowToken);
    await phone.open();
    await phone.submit({ name: "Ana" });
    await phone.submit({ ticks: [variations[0].id] });
    expect(phone.screen?.id).toBe("OBSERVATION");
    expect(phone.data).toMatchObject({ price_label: priceRanges[0].label, progress: "Passo 3 de 3" });
    await phone.submit({});
    expect(await readPerson(person.id)).toMatchObject({
      answerStatus: "participating",
      priceVoteId: priceRanges[0].id,
      observation: null,
    });
  });

  it("closing a notice only captures identity", async () => {
    const { event, person } = await collectingEvent();
    await setStage(event.id, "closed");
    const phone = phoneFor(person.flowToken);
    await phone.open();

    expect(phone.screen?.id).toBe("ENTRY_NOTICE");
    await phone.submit();
    expect(phone.ended).toBe(true);
    expect(phone.problems).toEqual([]);
    expect(await readPerson(person.id)).toMatchObject({ answerStatus: "none", answeredAt: null, waId: PHONE.waId });
  });

  it("a replayed nfm_reply is harmless", async () => {
    const { person, variations, priceRanges } = await collectingEvent();
    const phone = phoneFor(person.flowToken);
    await phone.open();
    await phone.submit({ name: "Ana" });
    await phone.submit({ ticks: [variations[0].id] });
    await phone.submit({ price_range: priceRanges[0].id });
    await phone.submit({ observation: "x" });
    const once = await readPerson(person.id);
    expect(once).toMatchObject({ waId: PHONE.waId, businessScopedId: PHONE.businessScopedId, profileName: PHONE.profileName });

    expect(await phone.replayReply()).toBe(200);
    expect(await phone.replayReply()).toBe(200);
    expect(await readPerson(person.id)).toEqual(once);
  });

  describe("with INIT not refiring on reopen", () => {
    it("a form closed mid-walk ends on the mid-flow notice at the next step", async () => {
      const { event, person, variations } = await collectingEvent();
      const phone = phoneFor(person.flowToken);
      await phone.open();
      await phone.submit({ name: "Ana" });

      await setStage(event.id, "closed");
      await phone.open({ refireInit: false });
      expect(phone.screen?.id).toBe("VARIATIONS");

      await phone.submit({ ticks: [variations[0].id] });
      expect(phone.screen?.id).toBe("NOTICE");
      expect(phone.problems).toEqual([]);
      expect((await readPerson(person.id)).answerStatus).toBe("none");
    });

    it("a reopened form lets the walk finish from where it stopped", async () => {
      const { event, person, variations, priceRanges } = await collectingEvent();
      const phone = phoneFor(person.flowToken);
      await phone.open();
      await phone.submit({ name: "Ana" });
      await phone.submit({ ticks: [variations[0].id] });

      await setStage(event.id, "closed");
      await setStage(event.id, "collecting");
      await phone.open({ refireInit: false });
      await phone.submit({ price_range: priceRanges[0].id });
      await phone.submit({});
      expect((await readPerson(person.id)).answerStatus).toBe("participating");
    });
  });

  describe("with INIT refiring on reopen", () => {
    it("a closed form shows the entry notice, and a reopened one starts over", async () => {
      const { event, person } = await collectingEvent();
      const phone = phoneFor(person.flowToken);
      await phone.open();
      await phone.submit({ name: "Ana" });

      await setStage(event.id, "closed");
      await phone.open();
      expect(phone.screen?.id).toBe("ENTRY_NOTICE");
      await phone.submit();
      expect(phone.ended).toBe(true);

      await setStage(event.id, "collecting");
      await phone.open();
      expect(phone.screen?.id).toBe("NAME");
      expect(phone.problems).toEqual([]);
    });

    it("someone who already answered sees the entry notice", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const phone = phoneFor(person.flowToken);
      await phone.open();
      await phone.submit({ name: "Ana" });
      await phone.submit({ ticks: [variations[0].id] });
      await phone.submit({ price_range: priceRanges[0].id });
      await phone.submit({});

      await phone.open();
      expect(phone.screen?.id).toBe("ENTRY_NOTICE");
      expect(phone.data.title).toBe("Resposta já enviada");
    });
  });

  it("doesn't call the endpoint until required fields are filled, as WhatsApp's own client", async () => {
    const { person } = await collectingEvent();
    const phone = phoneFor(person.flowToken);
    await phone.open();
    await phone.submit({ name: "" });
    expect(phone.screen?.id).toBe("NAME");
    expect(phone.snackbar).toContain("Nome completo");
    expect(phone.log).toHaveLength(1);
  });

  it("shows the endpoint's error on the same screen", async () => {
    const { person } = await collectingEvent();
    const phone = phoneFor(person.flowToken);
    await phone.open();
    await phone.submit({ name: "   " });
    expect(phone.screen?.id).toBe("NAME");
    expect(phone.snackbar).toBe("Digite seu nome.");
    expect(phone.problems).toEqual([]);
  });

  it("flags an invalid response and sends the endpoint an error notification", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { person } = await collectingEvent();
    // A Flow declaring a field the endpoint doesn't send, so its answer looks invalid to the client.
    const flow = structuredClone(deps.flow);
    flow.screens.find((s) => s.id === "NAME")!.data!.outro = { type: "string", __example__: "x" };

    const phone = new FlowSession({ ...deps, flow }, person.flowToken, PHONE);
    await phone.open();
    expect(phone.problems.join()).toMatch(/outro.*missing/);
    expect(phone.log.map((entry) => entry.request)).toEqual(["INIT", "error notification"]);
    expect(phone.log[1]).toMatchObject({ status: 200, response: { data: { acknowledged: true } }, problems: [] });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("flags a 427, which the endpoint must never send", async () => {
    const { person } = await collectingEvent();
    const phone = new FlowSession(
      { ...deps, post: async () => ({ status: 427, text: "" }) },
      person.flowToken,
      PHONE,
    );
    await phone.open();
    expect(phone.problems.join()).toMatch(/427 disables the button/);
  });
});
