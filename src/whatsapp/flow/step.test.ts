import { describe, expect, it } from "vitest";
import { flowStep, type FlowState } from "./step";

const V1 = { id: "11111111-1111-4111-8111-111111111111", label: "Inimigo Secreto" };
const V2 = { id: "22222222-2222-4222-8222-222222222222", label: "Amigolate" };
const P1 = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", label: "Até R$ 50" };
const P2 = { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", label: "R$ 50 a R$ 100" };
const TOKEN = "token";

function state(overrides: Partial<FlowState["person"]> & { stage?: FlowState["event"]["stage"] } = {}): FlowState {
  const { stage = "collecting", ...person } = overrides;
  return {
    event: { name: "Firma 2026", organizerName: "Pedro", stage },
    person: { answerStatus: "none", override: null, openedAt: new Date("2026-12-01T12:00:00Z"), ...person },
    variations: [V1, V2],
    priceRanges: [P1, P2],
  };
}

const exchange = (s: FlowState | null, screen: string, data: Record<string, unknown>) =>
  flowStep(s, "data_exchange", { screen, data, flow_token: TOKEN });

describe("flowStep without a person", () => {
  it("answers Meta's health check", () => {
    expect(flowStep(null, "ping", {})).toEqual({ response: { data: { status: "active" } }, commit: null });
  });

  it("acknowledges an error notification and commits nothing", () => {
    const payload = { screen: "OBSERVATION", flow_token: TOKEN, data: { error: "payload-schema-error", error_message: "x" } };
    expect(flowStep(state(), "data_exchange", payload)).toEqual({ response: { data: { acknowledged: true } }, commit: null });
    expect(flowStep(state(), "INIT", payload)).toEqual({ response: { data: { acknowledged: true } }, commit: null });
  });

  it("shows an unknown token, like builder preview, a notice and changes nothing", () => {
    const opened = flowStep(null, "INIT", { flow_token: "flows-builder-1" });
    expect(opened.response).toMatchObject({ screen: "ENTRY_NOTICE" });
    expect(opened.commit).toBeNull();

    const submitted = exchange(null, "OBSERVATION", { name: "Ana", ticks: [V1.id], price_range: P1.id });
    expect(submitted.response).toMatchObject({ screen: "NOTICE" });
    expect(submitted.commit).toBeNull();
  });
});

describe("flowStep on INIT", () => {
  it("opens on NAME with who invited them to what, and the first INIT marks the person as opened", () => {
    const { response, commit } = flowStep(state({ openedAt: null }), "INIT", { flow_token: TOKEN });
    expect(response).toEqual({
      screen: "NAME",
      data: {
        event_name: "Firma 2026",
        invitation: "Pedro convidou você para este amigo secreto.",
        progress: "Passo 1 de 4",
      },
    });
    expect(commit).toEqual({ type: "open" });
  });

  it("counts three steps when the Price Range step will be skipped", () => {
    const { response } = flowStep({ ...state(), priceRanges: [P1] }, "INIT", { flow_token: TOKEN });
    expect(response).toMatchObject({ data: { progress: "Passo 1 de 3" } });
  });

  it("counts two steps when both the Variation and Price Range steps will be skipped", () => {
    const { response } = flowStep({ ...state(), variations: [V1], priceRanges: [P1] }, "INIT", { flow_token: TOKEN });
    expect(response).toMatchObject({ data: { progress: "Passo 1 de 2" } });
  });

  it("doesn't mark opened twice", () => {
    expect(flowStep(state(), "INIT", { flow_token: TOKEN }).commit).toBeNull();
  });

  it.each([
    ["closed", state({ stage: "closed" })],
    ["drawn", state({ stage: "drawn" })],
    ["not yet open", state({ stage: "draft" })],
    ["already answered", state({ answerStatus: "participating" })],
    ["already declined", state({ answerStatus: "declined" })],
    ["excluded", state({ override: "exclude" })],
  ])("shows the entry notice when %s", (_name, s) => {
    const { response, commit } = flowStep(s, "INIT", { flow_token: TOKEN });
    expect(response).toMatchObject({ screen: "ENTRY_NOTICE", data: { title: expect.any(String), message: expect.any(String) } });
    expect(commit).toBeNull();
  });

  it("still records that a closed form was opened", () => {
    expect(flowStep(state({ stage: "closed", openedAt: null }), "INIT", { flow_token: TOKEN }).commit).toEqual({ type: "open" });
  });

  it("lets someone the admin force-included answer", () => {
    expect(flowStep(state({ override: "include" }), "INIT", { flow_token: TOKEN }).response).toMatchObject({ screen: "NAME" });
  });
});

describe("flowStep rechecks state at every step, because INIT may not refire", () => {
  const steps: [string, Record<string, unknown>][] = [
    ["NAME", { name: "Ana" }],
    ["VARIATIONS", { name: "Ana", ticks: [V1.id] }],
    ["PRICE_RANGE", { name: "Ana", ticks: [V1.id], price_range: P1.id }],
    ["OBSERVATION", { name: "Ana", ticks: [V1.id], price_range: P1.id }],
  ];
  const blocked: [string, FlowState][] = [
    ["closed", state({ stage: "closed" })],
    ["drawn", state({ stage: "drawn" })],
    ["answered", state({ answerStatus: "participating" })],
    ["declined", state({ answerStatus: "declined" })],
    ["excluded", state({ override: "exclude" })],
  ];

  for (const [screen, data] of steps) {
    // A retried final submit has its own rule, below.
    const cases = blocked.filter(([name]) => !(screen === "OBSERVATION" && name === "answered"));
    it.each(cases)(`${screen} shows the mid-flow notice and commits nothing when %s`, (_name, s) => {
      const { response, commit } = exchange(s, screen, data);
      expect(response).toMatchObject({ screen: "NOTICE" });
      expect(commit).toBeNull();
    });
  }
});

describe("flowStep when a phone re-sends the final step after its Answer was saved", () => {
  const retried = { name: "Outro nome", ticks: [V2.id], price_range: P2.id, observation: "Outra observação" };
  const answered = (overrides: Parameters<typeof state>[0] = {}) => state({ answerStatus: "participating", ...overrides });

  it.each([
    ["collecting", answered()],
    ["closed", answered({ stage: "closed" })],
    ["drawn", answered({ stage: "drawn" })],
    ["force-included", answered({ override: "include" })],
  ])("answers SUCCESS again and commits nothing when %s", (_name, s) => {
    expect(exchange(s, "OBSERVATION", retried)).toEqual({
      response: { screen: "SUCCESS", data: { extension_message_response: { params: { flow_token: TOKEN } } } },
      commit: null,
    });
  });

  it("doesn't look at what was re-sent, because the first Answer stands", () => {
    expect(exchange(answered(), "OBSERVATION", {})).toMatchObject({ response: { screen: "SUCCESS" }, commit: null });
  });

  it("keeps the notice for someone excluded after answering", () => {
    const { response, commit } = exchange(answered({ override: "exclude" }), "OBSERVATION", retried);
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });

  it("keeps the notice for an old row that says declined", () => {
    expect(exchange(state({ answerStatus: "declined" }), "OBSERVATION", retried).response).toMatchObject({ screen: "NOTICE" });
  });

  it("keeps the notice when the form is reopened", () => {
    const { response } = flowStep(answered(), "INIT", { screen: "OBSERVATION", flow_token: TOKEN });
    expect(response).toMatchObject({ screen: "ENTRY_NOTICE", data: { title: "Resposta já enviada" } });
  });

  it("keeps the notice on every earlier screen", () => {
    for (const screen of ["NAME", "VARIATIONS", "PRICE_RANGE"]) {
      expect(exchange(answered(), screen, retried).response).toMatchObject({ screen: "NOTICE", data: { title: "Resposta já enviada" } });
    }
  });
});

describe("flowStep on NAME", () => {
  it("offers only the Variations, and carries the trimmed name", () => {
    const { response, commit } = exchange(state(), "NAME", { name: "  Ana Souza " });
    expect(response).toEqual({
      screen: "VARIATIONS",
      data: {
        name: "Ana Souza",
        variations: [
          { id: V1.id, title: V1.label },
          { id: V2.id, title: V2.label },
        ],
        single_variation: false,
        progress: "Passo 2 de 4",
      },
    });
    expect(commit).toBeNull();
  });

  it("skips VARIATIONS and PRICE_RANGE when there is one of each, ticking the only Variation", () => {
    const s = { ...state(), variations: [V1], priceRanges: [P1] };
    const { response, commit } = exchange(s, "NAME", { name: "Ana" });
    expect(response).toEqual({
      screen: "OBSERVATION",
      data: {
        name: "Ana",
        ticks: [V1.id],
        price_range: P1.id,
        ticked_labels: "Inimigo Secreto",
        ticks_consequence: "Esta é a única variação deste amigo secreto.",
        price_label: "Até R$ 50",
        progress: "Passo 2 de 2",
      },
    });
    expect(commit).toBeNull();

    const submitted = exchange(s, "OBSERVATION", { name: "Ana", ticks: [V1.id], price_range: P1.id });
    expect(submitted.commit).toEqual({
      type: "answer",
      name: "Ana",
      variationIds: [V1.id],
      priceRangeId: P1.id,
      observation: null,
    });
  });

  it("goes straight to PRICE_RANGE when there is one Variation but several Price Ranges", () => {
    const { response } = exchange({ ...state(), variations: [V1] }, "NAME", { name: "Ana" });
    expect(response).toMatchObject({ screen: "PRICE_RANGE", data: { ticks: [V1.id], progress: "Passo 2 de 3" } });
  });

  it("still asks for the name first when there is one Variation", () => {
    const { response } = exchange({ ...state(), variations: [V1] }, "NAME", { name: " " });
    expect(response).toMatchObject({ screen: "NAME", data: { error_message: expect.any(String) } });
  });

  it.each([[""], ["   "], [undefined], [42], ["x".repeat(81)]])("asks again for the name given %j", (name) => {
    const { response, commit } = exchange(state(), "NAME", { name });
    expect(response).toMatchObject({ screen: "NAME", data: { error_message: expect.any(String) } });
    expect(commit).toBeNull();
  });
});

describe("flowStep on VARIATIONS", () => {
  it("goes to PRICE_RANGE with the Price Ranges", () => {
    const { response, commit } = exchange(state(), "VARIATIONS", { name: "Ana", ticks: [V2.id, V1.id] });
    expect(response).toEqual({
      screen: "PRICE_RANGE",
      data: {
        name: "Ana",
        ticks: [V2.id, V1.id],
        price_ranges: [
          { id: P1.id, title: P1.label },
          { id: P2.id, title: P2.label },
        ],
        progress: "Passo 3 de 4",
      },
    });
    expect(commit).toBeNull();
  });

  it("skips PRICE_RANGE when there is only one Price Range, carrying it to OBSERVATION", () => {
    const s = { ...state(), priceRanges: [P1] };
    const { response } = exchange(s, "VARIATIONS", { name: "Ana", ticks: [V1.id] });
    expect(response).toEqual({
      screen: "OBSERVATION",
      data: {
        name: "Ana",
        ticks: [V1.id],
        price_range: P1.id,
        ticked_labels: "Inimigo Secreto",
        ticks_consequence: "Você marcou 1 de 2. Se vencer outra, você fica de fora desta rodada.",
        price_label: "Até R$ 50",
        progress: "Passo 3 de 3",
      },
    });
  });

  it.each([[[]], [undefined], ["texto"]])("asks again given %j", (ticks) => {
    const { response, commit } = exchange(state(), "VARIATIONS", { name: "Ana", ticks });
    expect(response).toMatchObject({ screen: "VARIATIONS", data: { error_message: expect.any(String) } });
    expect(commit).toBeNull();
  });

  it("asks again with fresh options when a ticked Variation no longer exists", () => {
    const { response, commit } = exchange(state(), "VARIATIONS", { name: "Ana", ticks: [V1.id, "removida"] });
    expect(response).toMatchObject({ screen: "VARIATIONS", data: { error_message: expect.any(String) } });
    expect(JSON.stringify(response)).not.toContain("removida");
    expect(commit).toBeNull();
  });

  it("can't route back to NAME when the name was lost, so it asks to start over", () => {
    const { response, commit } = exchange(state(), "VARIATIONS", { ticks: [V1.id] });
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });
});

describe("flowStep on PRICE_RANGE", () => {
  it("goes to OBSERVATION, carrying the choices", () => {
    const { response, commit } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: [V1.id], price_range: P2.id });
    expect(response).toEqual({
      screen: "OBSERVATION",
      data: {
        name: "Ana",
        ticks: [V1.id],
        price_range: P2.id,
        ticked_labels: "Inimigo Secreto",
        ticks_consequence: "Você marcou 1 de 2. Se vencer outra, você fica de fora desta rodada.",
        price_label: "R$ 50 a R$ 100",
        progress: "Passo 4 de 4",
      },
    });
    expect(commit).toBeNull();
  });

  it("lists the review's Variations in the Event's order, not the order they were ticked", () => {
    const { response } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: [V2.id, V1.id], price_range: P1.id });
    expect(response).toMatchObject({ data: { ticked_labels: "Inimigo Secreto, Amigolate" } });
  });

  it("tells someone who ticked everything that the winner will be one of theirs", () => {
    const { response } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: [V1.id, V2.id], price_range: P1.id });
    expect(response).toMatchObject({
      data: { ticks_consequence: "Você marcou todas, então a vencedora vai ser uma das suas." },
    });
  });

  it("doesn't warn about another Variation winning when there is no other", () => {
    const s = { ...state(), variations: [V1] };
    const { response } = exchange(s, "PRICE_RANGE", { name: "Ana", ticks: [V1.id], price_range: P1.id });
    expect(response).toMatchObject({
      data: { ticks_consequence: "Esta é a única variação deste amigo secreto." },
    });
  });

  it("keeps what an admin or a person typed exactly as typed, since it only reaches plain text", () => {
    const hostile = { id: V1.id, label: "**Grátis** _já_ [x](http://a)" };
    const s = { ...state(), variations: [hostile, V2], priceRanges: [{ id: P1.id, label: "~~R$ 1~~" }, P2] };
    const { response } = exchange(s, "PRICE_RANGE", { name: "Ana **Souza**", ticks: [V1.id], price_range: P1.id });
    expect(response).toMatchObject({
      data: { name: "Ana **Souza**", ticked_labels: "**Grátis** _já_ [x](http://a)", price_label: "~~R$ 1~~" },
    });
  });

  it.each([[undefined], [""], ["removida"]])("asks again with fresh options given %j", (price_range) => {
    const { response, commit } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: [V1.id], price_range });
    expect(response).toMatchObject({
      screen: "PRICE_RANGE",
      data: { name: "Ana", ticks: [V1.id], price_ranges: [{ id: P1.id }, { id: P2.id }], error_message: expect.any(String) },
    });
    expect(commit).toBeNull();
  });

  it("drops a ticked Variation removed since the last screen", () => {
    const { response } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: [V1.id, "removida"], price_range: P2.id });
    expect(response).toMatchObject({
      screen: "OBSERVATION",
      data: { name: "Ana", ticks: [V1.id], price_range: P2.id, ticked_labels: "Inimigo Secreto" },
    });
  });

  it("asks to start over when every ticked Variation was removed", () => {
    const { response, commit } = exchange(state(), "PRICE_RANGE", { name: "Ana", ticks: ["removida"], price_range: P2.id });
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });
});

describe("flowStep on OBSERVATION", () => {
  it("commits the Answer and finishes with SUCCESS carrying the flow token", () => {
    const { response, commit } = exchange(state(), "OBSERVATION", {
      name: "Ana",
      ticks: [V1.id, V2.id],
      price_range: P2.id,
      observation: "  Alergia a amendoim\n",
    });
    expect(commit).toEqual({
      type: "answer",
      name: "Ana",
      variationIds: [V1.id, V2.id],
      priceRangeId: P2.id,
      observation: "Alergia a amendoim",
    });
    expect(response).toEqual({
      screen: "SUCCESS",
      data: { extension_message_response: { params: { flow_token: TOKEN } } },
    });
  });

  it.each([[undefined], [""], ["   "]])("stores an empty observation %j as none", (observation) => {
    const { commit } = exchange(state(), "OBSERVATION", { name: "Ana", ticks: [V1.id], price_range: P1.id, observation });
    expect(commit).toMatchObject({ type: "answer", observation: null });
  });

  it("commits the only Price Range when PRICE_RANGE was skipped", () => {
    const s = { ...state(), priceRanges: [P1] };
    const { commit } = exchange(s, "OBSERVATION", { name: "Ana", ticks: [V1.id], price_range: P1.id });
    expect(commit).toMatchObject({ type: "answer", priceRangeId: P1.id });
  });

  it("asks again when the observation is too long", () => {
    const { response, commit } = exchange(state(), "OBSERVATION", {
      name: "Ana",
      ticks: [V1.id],
      price_range: P1.id,
      observation: "x".repeat(301),
    });
    expect(response).toEqual({
      screen: "OBSERVATION",
      data: {
        name: "Ana",
        ticks: [V1.id],
        price_range: P1.id,
        ticked_labels: "Inimigo Secreto",
        ticks_consequence: "Você marcou 1 de 2. Se vencer outra, você fica de fora desta rodada.",
        price_label: "Até R$ 50",
        progress: "Passo 4 de 4",
        error_message: expect.any(String),
      },
    });
    expect(commit).toBeNull();
  });

  it("never reviews a blank Price Range, which WhatsApp would reject, when the Event has none", () => {
    const s = { ...state(), priceRanges: [] };
    const { response } = exchange(s, "VARIATIONS", { name: "Ana", ticks: [V1.id] });
    expect(response).toMatchObject({ screen: "OBSERVATION", data: { price_range: "", price_label: "Sem faixa definida" } });
  });

  it.each([
    ["the name", { ticks: [V1.id], price_range: P1.id }],
    ["every Variation", { name: "Ana", ticks: ["removida"], price_range: P1.id }],
    ["the Price Range", { name: "Ana", ticks: [V1.id], price_range: "removida" }],
  ])("asks to start over when it lost %s, and commits nothing", (_name, data) => {
    const { response, commit } = exchange(state(), "OBSERVATION", data);
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });
});

describe("flowStep during a rollout, when a phone still holds the previous Flow JSON", () => {
  it("commits nothing from the old final screen, whose answer can't be trusted to mean the same", () => {
    const { response, commit } = exchange(state(), "OBS", { nome: "Ana", marcadas: [V1.id], faixa: P1.id, observacao: "x" });
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });
});

describe("flowStep on anything else", () => {
  it("asks to start over from a screen it doesn't know", () => {
    const { response, commit } = exchange(state(), "NOTICE", {});
    expect(response).toMatchObject({ screen: "NOTICE" });
    expect(commit).toBeNull();
  });
});
