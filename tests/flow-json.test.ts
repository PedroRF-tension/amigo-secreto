import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lintFlow, validateResponse, visibleComponents, type FlowComponent, type FlowJson } from "../dev/simulator/flow/lint";
import { MAX_NAME_LENGTH } from "../src/domain/events/rules";
import { NAME_MAX_CHARS, OBSERVATION_MAX_CHARS, flowStep, type FlowState } from "../src/whatsapp/flow/step";
import published from "../src/whatsapp/flow/flow.json";

const flow = published as unknown as FlowJson;
const copy = (): FlowJson => structuredClone(flow);
const screenOf = (f: FlowJson, id: string) => f.screens.find((s) => s.id === id)!;
const child = (f: FlowJson, id: string, type: string) =>
  screenOf(f, id).layout.children.find((c) => c.type === type) as Record<string, unknown>;
const branch = (f: FlowJson, id: string) => child(f, id, "If") as { then: FlowComponent[]; else?: FlowComponent[] };

/** Every component in the Flow, including both branches of an `If`. */
function everyComponent(f: FlowJson): FlowComponent[] {
  const walk = (list: FlowComponent[]): FlowComponent[] =>
    list.flatMap((c) => [c, ...walk((c.then as FlowComponent[]) ?? []), ...walk((c.else as FlowComponent[]) ?? [])]);
  return f.screens.flatMap((s) => walk(s.layout.children));
}

describe("flow.json", () => {
  it("passes the lint", () => {
    expect(lintFlow(flow)).toEqual([]);
  });

  it("agrees with the limits flowStep enforces", () => {
    expect(child(flow, "NAME", "TextInput")["max-chars"]).toBe(NAME_MAX_CHARS);
    expect(child(flow, "OBSERVATION", "TextArea")["max-length"]).toBe(OBSERVATION_MAX_CHARS);
  });

  it("tells people on OBSERVATION who gets their name and observation", () => {
    expect(child(flow, "OBSERVATION", "TextBody").text).toContain("Seu nome e sua observação vão para quem tirar você");
  });

  it("is honest that participation depends on the winner, unless there's only one Variation", () => {
    const wording = (single_variation: boolean) =>
      visibleComponents(screenOf(flow, "VARIATIONS").layout.children, { single_variation })
        .map((c) => c.text)
        .join(" ");
    expect(wording(false)).toContain("se a variação vencedora não estiver entre as que você marcou, você fica de fora");
    expect(wording(true)).toContain("uma variação só");
    expect(wording(true)).not.toContain("fica de fora");
  });

  it("keeps everything typed by an admin or a person out of markdown, so it can't fake emphasis", () => {
    const rich = everyComponent(flow).filter((c) => c.markdown === true);
    expect(rich.length).toBeGreaterThan(0);
    for (const { text } of rich) expect(text).not.toContain("${");
  });

  it("embeds the committed banner, within Meta's size and format limits", () => {
    const banner = readFileSync(new URL("../src/whatsapp/flow/assets/banner.jpg", import.meta.url));
    expect(banner.length).toBeLessThan(300 * 1024);
    expect(banner.subarray(0, 3).toString("hex")).toBe("ffd8ff");

    const images = everyComponent(flow).filter((c) => c.type === "Image");
    expect(images.length).toBeGreaterThan(0);
    for (const { src } of images) expect(src).toBe(banner.toString("base64"));
  });

  it("has no way to decline, which the owner removed", () => {
    // Without the banner's base64, where those letters could turn up by chance.
    const wording = JSON.stringify(flow, (key, value) => (key === "src" ? undefined : value));
    expect(wording).not.toMatch(/não quero|não vou participar|recus|declin/i);
  });

  it("is forward-only and fits the routing limit", () => {
    for (const [from, targets] of Object.entries(flow.routing_model)) {
      expect(targets.length).toBeLessThanOrEqual(10);
      for (const to of targets) expect(flow.routing_model[to]).not.toContain(from);
    }
  });

  it("never lets the entry notice or NAME be reached mid-flow", () => {
    const targets = Object.values(flow.routing_model).flat();
    expect(targets).not.toContain("NAME");
    expect(targets).not.toContain("ENTRY_NOTICE");
    expect(targets).toContain("NOTICE");
  });
});

describe("lintFlow catches", () => {
  const cases: [string, (f: FlowJson) => void, RegExp][] = [
    [
      "an option title over 30 characters",
      (f) => {
        (screenOf(f, "VARIATIONS").data!.variations.__example__ as { title: string }[])[0].title = "x".repeat(31);
      },
      /title.*30/,
    ],
    [
      "more than 20 options",
      (f) => {
        const example = Array.from({ length: 21 }, (_, i) => ({ id: String(i), title: "Opção" }));
        screenOf(f, "VARIATIONS").data!.variations.__example__ = example;
      },
      /20 options/,
    ],
    [
      "no options",
      (f) => {
        screenOf(f, "PRICE_RANGE").data!.price_ranges.__example__ = [];
      },
      /at least 1 option/,
    ],
    [
      "a TextInput label over 20 characters",
      (f) => {
        child(f, "NAME", "TextInput").label = "x".repeat(21);
      },
      /label.*20/,
    ],
    [
      "a TextArea label over 20 characters",
      (f) => {
        child(f, "OBSERVATION", "TextArea").label = "x".repeat(21);
      },
      /label.*20/,
    ],
    [
      "a helper text over 80 characters",
      (f) => {
        child(f, "OBSERVATION", "TextArea")["helper-text"] = "x".repeat(81);
      },
      /helper-text.*80/,
    ],
    [
      "a null anywhere",
      (f) => {
        (f as unknown as Record<string, unknown>).extra = { deep: [null] };
      },
      /null/,
    ],
    [
      "more than 10 routing branches from one screen",
      (f) => {
        const ids = Array.from({ length: 11 }, (_, i) => `EXTRA_${"ABCDEFGHIJK"[i]}`);
        for (const id of ids) {
          f.screens.push(structuredClone({ ...screenOf(f, "NOTICE"), id }));
          f.routing_model[id] = [];
        }
        f.routing_model.NAME = [...f.routing_model.NAME, ...ids];
      },
      /branches/,
    ],
    [
      "a route going backwards",
      (f) => {
        f.routing_model.VARIATIONS.push("NAME");
      },
      /forward|loop/i,
    ],
    [
      "a route to itself",
      (f) => {
        f.routing_model.PRICE_RANGE.push("PRICE_RANGE");
      },
      /itself/,
    ],
    [
      "a route to a screen that doesn't exist",
      (f) => {
        f.routing_model.PRICE_RANGE.push("NADA");
      },
      /NADA/,
    ],
    [
      "a screen missing from the routing model",
      (f) => {
        delete f.routing_model.PRICE_RANGE;
      },
      /PRICE_RANGE.*routing/,
    ],
    [
      "a screen connected to nothing",
      (f) => {
        f.routing_model.ENTRY_NOTICE = [];
      },
      /connected/,
    ],
    [
      "a dead end that isn't terminal",
      (f) => {
        screenOf(f, "NOTICE").terminal = false;
        delete screenOf(f, "NOTICE").success;
      },
      /terminal/,
    ],
    [
      "no entry screen",
      (f) => {
        f.routing_model.NOTICE.push("NAME");
        f.routing_model.NOTICE.push("ENTRY_NOTICE");
      },
      /entry/,
    ],
    [
      "no successful terminal screen",
      (f) => {
        screenOf(f, "OBSERVATION").success = false;
      },
      /success/,
    ],
    [
      "a terminal screen without a Footer",
      (f) => {
        const s = screenOf(f, "NOTICE");
        s.layout.children = s.layout.children.filter((c) => c.type !== "Footer");
      },
      /Footer/,
    ],
    [
      "a footer label over 35 characters",
      (f) => {
        child(f, "NAME", "Footer").label = "x".repeat(36);
      },
      /label.*35/,
    ],
    [
      "a data property without an example",
      (f) => {
        delete screenOf(f, "OBSERVATION").data!.price_range.__example__;
      },
      /__example__/,
    ],
    [
      "a reference to data the screen doesn't declare",
      (f) => {
        delete screenOf(f, "OBSERVATION").data!.price_range;
      },
      /price_range/,
    ],
    [
      "a reference to a form field that doesn't exist",
      (f) => {
        child(f, "OBSERVATION", "TextArea").name = "outra";
      },
      /observation/,
    ],
    [
      "refresh_on_back, because the endpoint doesn't handle BACK",
      (f) => {
        screenOf(f, "PRICE_RANGE").refresh_on_back = true;
      },
      /refresh_on_back/,
    ],
    [
      "navigate, which would skip the recheck at the endpoint",
      (f) => {
        (child(f, "NAME", "Footer")["on-click-action"] as { name: string }).name = "navigate";
      },
      /navigate/,
    ],
    [
      "complete on a screen that isn't terminal",
      (f) => {
        (child(f, "NAME", "Footer")["on-click-action"] as { name: string }).name = "complete";
      },
      /complete/,
    ],
    [
      "the reserved SUCCESS screen id",
      (f) => {
        const s = screenOf(f, "NOTICE");
        s.id = "SUCCESS";
        delete f.routing_model.NOTICE;
        f.routing_model.SUCCESS = [];
        for (const k of Object.keys(f.routing_model)) {
          f.routing_model[k] = f.routing_model[k].map((t) => (t === "NOTICE" ? "SUCCESS" : t));
        }
      },
      /SUCCESS/,
    ],
    [
      "an unsupported Flow JSON version",
      (f) => {
        f.version = "4.0";
      },
      /version/,
    ],
    [
      "a component the simulator doesn't know",
      (f) => {
        screenOf(f, "NAME").layout.children.push({ type: "Holograma" });
      },
      /Holograma/,
    ],
  ];

  const hugeImage = Buffer.concat([Buffer.from("ffd8ff", "hex"), Buffer.alloc(301 * 1024)]).toString("base64");
  const moreCases: typeof cases = [
    [
      "an Image over Meta's recommended size",
      (f) => {
        child(f, "NAME", "Image").src = hugeImage;
      },
      /Image.*300 KB/,
    ],
    [
      "an Image that isn't a JPEG or a PNG",
      (f) => {
        child(f, "NAME", "Image").src = Buffer.from("GIF89a").toString("base64");
      },
      /JPEG or PNG/,
    ],
    [
      "an empty Image",
      (f) => {
        child(f, "NAME", "Image").src = "";
      },
      /JPEG or PNG/,
    ],
    [
      "more than 3 Images on a screen",
      (f) => {
        const image = child(f, "NAME", "Image") as FlowComponent;
        screenOf(f, "NAME").layout.children.push(image, image, image);
      },
      /4 Images.*3/,
    ],
    [
      "an Image without alt text",
      (f) => {
        delete child(f, "NAME", "Image")["alt-text"];
      },
      /alt-text/,
    ],
    [
      "an Image with a scale type Meta doesn't have",
      (f) => {
        child(f, "NAME", "Image")["scale-type"] = "stretch";
      },
      /scale-type/,
    ],
    [
      "an If with an empty branch",
      (f) => {
        branch(f, "VARIATIONS").then = [];
      },
      /If.*then/,
    ],
    [
      "an If condition the simulator can't evaluate",
      (f) => {
        child(f, "VARIATIONS", "If").condition = "${form.ticks} > 1";
      },
      /condition/,
    ],
    [
      "an If reading data the screen doesn't declare",
      (f) => {
        child(f, "VARIATIONS", "If").condition = "${data.nowhere}";
      },
      /nowhere/,
    ],
    [
      "an If nested more than 3 levels deep",
      (f) => {
        const nest = (inner: FlowComponent): FlowComponent => ({
          type: "If",
          condition: "${data.single_variation}",
          then: [inner],
        });
        branch(f, "VARIATIONS").then = [nest(nest(nest({ type: "TextBody", text: "fundo" })))];
      },
      /nested/,
    ],
    [
      "a Footer inside an If, which the walk doesn't follow",
      (f) => {
        branch(f, "VARIATIONS").then.push(structuredClone(child(f, "VARIATIONS", "Footer")) as FlowComponent);
      },
      /Footer.*If/,
    ],
    [
      "over-limit text inside an If",
      (f) => {
        branch(f, "VARIATIONS").then.push({ type: "TextHeading", text: "x".repeat(81) });
      },
      /text.*80/,
    ],
    [
      "a form field repeated across an If's branches",
      (f) => {
        const field = structuredClone(child(f, "VARIATIONS", "CheckboxGroup")) as FlowComponent;
        branch(f, "VARIATIONS").then.push(field);
      },
      /ticks.*once/,
    ],
    [
      "a dynamic value in a markdown component",
      (f) => {
        const text = screenOf(f, "NAME").layout.children.find((c) => c.markdown === true)!;
        text.text = "Oi, ${data.event_name}";
      },
      /markdown/,
    ],
    [
      "a dynamic value in a markdown component inside an If",
      (f) => {
        branch(f, "VARIATIONS").then.push({ type: "TextBody", markdown: true, text: "${data.name}" });
      },
      /markdown/,
    ],
    [
      "markdown on a component that can't have it",
      (f) => {
        child(f, "NAME", "TextHeading").markdown = true;
      },
      /markdown/,
    ],
    [
      "a font weight Meta doesn't have",
      (f) => {
        const value = screenOf(f, "OBSERVATION").layout.children.find((c) => c["font-weight"])!;
        value["font-weight"] = "heavy";
      },
      /font-weight/,
    ],
    [
      "a label variant Meta doesn't have",
      (f) => {
        child(f, "NAME", "TextInput")["label-variant"] = "huge";
      },
      /label-variant/,
    ],
    [
      "a center caption next to a side caption",
      (f) => {
        child(f, "NAME", "Footer")["left-caption"] = "Oi";
      },
      /center-caption/,
    ],
    [
      "a right caption without a left one",
      (f) => {
        const footer = child(f, "NAME", "Footer");
        delete footer["center-caption"];
        footer["right-caption"] = "Oi";
      },
      /right-caption/,
    ],
    [
      "a Flow JSON over 10 MB",
      (f) => {
        (f as unknown as Record<string, unknown>).extra = "x".repeat(10 * 1024 * 1024);
      },
      /10 MB/,
    ],
  ];

  it.each(moreCases)("%s", (_name, corrupt, expected) => {
    const f = copy();
    corrupt(f);
    expect(lintFlow(f).join("\n")).toMatch(expected);
  });

  it.each(cases)("%s", (_name, corrupt, expected) => {
    const f = copy();
    corrupt(f);
    expect(lintFlow(f).join("\n")).toMatch(expected);
  });
});

describe("validateResponse", () => {
  const NAME_DATA = { event_name: "Firma 2026", invitation: "Oi", progress: "Passo 1 de 4" };
  const init = { action: "INIT" as const };
  const from = (screen: string) => ({ action: "data_exchange" as const, from: screen });

  it("accepts a well-formed INIT response on an entry screen", () => {
    expect(validateResponse(flow, init, { screen: "NAME", data: NAME_DATA })).toEqual([]);
    expect(validateResponse(flow, init, { screen: "ENTRY_NOTICE", data: { title: "a", message: "b" } })).toEqual([]);
  });

  it("refuses INIT on a screen with an inbound edge", () => {
    const errors = validateResponse(flow, init, { screen: "NOTICE", data: { title: "a", message: "b" } });
    expect(errors.join()).toMatch(/entry/);
  });

  it("refuses a transition outside the routing model", () => {
    const errors = validateResponse(flow, from("OBSERVATION"), { screen: "NAME", data: NAME_DATA });
    expect(errors.join()).toMatch(/OBSERVATION.*NAME/);
  });

  it("allows refreshing the current screen with an error message", () => {
    const response = { screen: "NAME", data: { ...NAME_DATA, error_message: "Digite seu nome." } };
    expect(validateResponse(flow, from("NAME"), response)).toEqual([]);
  });

  it("refuses null, missing, undeclared and wrongly typed data", () => {
    const check = (data: Record<string, unknown>) =>
      validateResponse(flow, from("VARIATIONS"), { screen: "OBSERVATION", data }).join("\n");
    const good = {
      name: "Ana",
      ticks: ["1"],
      price_range: "1",
      ticked_labels: "Inimigo Secreto",
      ticks_consequence: "Você marcou 1 de 2.",
      price_label: "Até R$ 50",
      progress: "Passo 4 de 4",
    };
    expect(check(good)).toBe("");
    expect(check({ ...good, price_range: null })).toMatch(/null/);
    const withoutPrice: Record<string, unknown> = { ...good };
    delete withoutPrice.price_range;
    expect(check(withoutPrice)).toMatch(/price_range.*missing/);
    expect(check({ ...good, outra: "x" })).toMatch(/outra.*declared/);
    expect(check({ ...good, name: 1 })).toMatch(/name.*string/);
    expect(check({ ...good, ticks: "1" })).toMatch(/ticks.*array/);
  });

  it("applies the component limits to data bound at runtime", () => {
    const check = (variations: unknown[]) =>
      validateResponse(flow, from("NAME"), {
        screen: "VARIATIONS",
        data: { name: "Ana", variations, single_variation: false, progress: "Passo 2 de 4" },
      }).join("\n");
    expect(check([{ id: "1", title: "ok" }])).toBe("");
    expect(check([{ id: "1", title: "x".repeat(31) }])).toMatch(/title.*30/);
    expect(check(Array.from({ length: 21 }, (_, i) => ({ id: String(i), title: "x" })))).toMatch(/20 options/);
    expect(check([])).toMatch(/at least 1 option/);

    const heading = validateResponse(flow, from("OBSERVATION"), {
      screen: "NOTICE",
      data: { title: "x".repeat(81), message: "b" },
    });
    expect(heading.join()).toMatch(/text.*80/);
    const blank = validateResponse(flow, from("OBSERVATION"), { screen: "NOTICE", data: { title: "  ", message: "b" } });
    expect(blank.join()).toMatch(/blank/);

    const caption = validateResponse(flow, { action: "INIT" }, { screen: "NAME", data: { ...NAME_DATA, progress: "x".repeat(16) } });
    expect(caption.join()).toMatch(/center-caption.*15/);
  });

  it("applies the limits inside an If to the branch that shows", () => {
    const withLongText = copy();
    branch(withLongText, "VARIATIONS").then = [{ type: "TextBody", text: "${data.name}" }];
    branch(withLongText, "VARIATIONS").else = [{ type: "TextHeading", text: "${data.name}" }];
    const check = (single: boolean) =>
      validateResponse(withLongText, from("NAME"), {
        screen: "VARIATIONS",
        data: {
          name: "x".repeat(81),
          variations: [{ id: "1", title: "ok" }],
          single_variation: single,
          progress: "Passo 2 de 4",
        },
      }).join("\n");
    expect(check(true)).toBe("");
    expect(check(false)).toMatch(/text.*80/);
  });

  it("refuses a response over Meta's 1 MB payload limit", () => {
    const errors = validateResponse(flow, { action: "INIT" }, {
      screen: "NOTICE",
      data: { title: "a", message: "x".repeat(1024 * 1024) },
    });
    expect(errors.join()).toMatch(/1 MB/);
  });

  it("needs the flow token on SUCCESS, and only ends from a terminal screen", () => {
    const success = (params: object) => ({ screen: "SUCCESS", data: { extension_message_response: { params } } });
    expect(validateResponse(flow, from("OBSERVATION"), success({ flow_token: "t" }))).toEqual([]);
    expect(validateResponse(flow, from("OBSERVATION"), success({})).join()).toMatch(/flow_token/);
    expect(validateResponse(flow, from("NAME"), success({ flow_token: "t" })).join()).toMatch(/terminal/);
  });

  it("knows the health check and error acknowledgement shapes", () => {
    expect(validateResponse(flow, { action: "ping" }, { data: { status: "active" } })).toEqual([]);
    expect(validateResponse(flow, { action: "ping" }, { data: { status: "x" } }).join()).toMatch(/status/);
    expect(validateResponse(flow, { action: "error" }, { data: { acknowledged: true } })).toEqual([]);
    expect(validateResponse(flow, { action: "error" }, {}).join()).toMatch(/acknowledged/);
  });
});

describe("every flowStep response fits flow.json", () => {
  const V = Array.from({ length: 20 }, (_, i) => ({ id: `v${i}`, label: "x".repeat(30) }));
  const P = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, label: "y".repeat(30) }));
  const state = (over: Partial<FlowState> = {}, stage: FlowState["event"]["stage"] = "collecting"): FlowState => ({
    event: { name: "e".repeat(MAX_NAME_LENGTH), organizerName: "o".repeat(MAX_NAME_LENGTH), stage },
    person: { answerStatus: "none", override: null, openedAt: null },
    variations: V,
    priceRanges: P,
    ...over,
  });
  const walk: [string, FlowState | null, string, Record<string, unknown>][] = [
    ["NAME to VARIATIONS", state(), "NAME", { name: "Ana" }],
    ["NAME to VARIATIONS, with only one", state({ variations: [V[0]] }), "NAME", { name: "Ana" }],
    ["every Variation ticked, on the review", state({ priceRanges: [P[0]] }), "VARIATIONS", { name: "n".repeat(NAME_MAX_CHARS), ticks: V.map((v) => v.id) }],
    ["a blank name", state(), "NAME", { name: "" }],
    ["VARIATIONS to PRICE_RANGE", state(), "VARIATIONS", { name: "Ana", ticks: ["v0"] }],
    ["VARIATIONS to OBSERVATION", state({ priceRanges: [P[0]] }), "VARIATIONS", { name: "Ana", ticks: ["v0"] }],
    ["no ticks", state(), "VARIATIONS", { name: "Ana", ticks: [] }],
    ["PRICE_RANGE to OBSERVATION", state(), "PRICE_RANGE", { name: "Ana", ticks: ["v0"], price_range: "p0" }],
    ["no price", state(), "PRICE_RANGE", { name: "Ana", ticks: ["v0"] }],
    ["OBSERVATION to SUCCESS", state(), "OBSERVATION", { name: "Ana", ticks: ["v0"], price_range: "p0", observation: "x" }],
    ["a long observation", state(), "OBSERVATION", { name: "Ana", ticks: ["v0"], price_range: "p0", observation: "x".repeat(301) }],
    ["a lost draft", state(), "OBSERVATION", {}],
    ["a closed form", state({}, "closed"), "OBSERVATION", { name: "Ana" }],
    ["an unknown token", null, "NAME", { name: "Ana" }],
  ];

  it.each(walk)("%s", (_name, s, screen, data) => {
    const { response } = flowStep(s, "data_exchange", { screen, data, flow_token: "t" });
    expect(validateResponse(flow, { action: "data_exchange", from: screen }, response)).toEqual([]);
  });

  it.each([
    ["an open form", state()],
    ["a closed form", state({}, "closed")],
    ["a drawn form", state({}, "drawn")],
    ["a form not yet open", state({}, "draft")],
    ["someone excluded", state({ person: { answerStatus: "none", override: "exclude", openedAt: null } })],
    ["someone who answered", state({ person: { answerStatus: "participating", override: null, openedAt: null } })],
    ["someone who declined", state({ person: { answerStatus: "declined", override: null, openedAt: null } })],
    ["an unknown token", null],
  ])("INIT on %s", (_name, s) => {
    const { response } = flowStep(s, "INIT", { flow_token: "t" });
    expect(validateResponse(flow, { action: "INIT" }, response)).toEqual([]);
  });
});
