import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkSend } from "../dev/simulator/graph/check-send";
import { messageFor, templateMessage, type TemplateDefinition } from "../src/whatsapp/templates";
import { TEST_WHATSAPP } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const invite = () =>
  templateMessage(
    "amigo_secreto_confirmacao_r5",
    { organizador: "Pedro", evento: "Natal", prazo: "20/12" },
    { flowToken: "token" },
  ) as unknown as Record<string, unknown> & { components: { type: string; parameters: { text?: string }[] }[] };

describe("Graph simulator", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack();
  });
  afterAll(() => stack.stop());
  beforeEach(() => {
    stack.simulator.reset();
    stack.simulator.script("silent", { times: 20 });
  });

  const send = (template: unknown, token = TEST_WHATSAPP.accessToken, phoneId = TEST_WHATSAPP.phoneNumberId) =>
    fetch(`${stack.graphBaseUrl}/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: "5548999990001", type: "template", template }),
    });

  const errorCode = async (response: Response) => ((await response.json()) as { error: { code: number } }).error.code;

  it("accepts a send that matches the registry", async () => {
    const response = await send(invite());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { messages: { id: string }[] };
    expect(body.messages[0].id).toMatch(/^wamid\./);
  });

  it("accepts the Answer's confirmation, which has no header or button", async () => {
    expect((await send(templateMessage("amigo_secreto_recebida", { evento: "Natal" }))).status).toBe(200);
  });

  it("rejects an empty parameter", async () => {
    const template = invite();
    template.components[1].parameters[2].text = "  ";
    const response = await send(template);
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe(131008);
  });

  it("rejects a parameter with a line break", async () => {
    const template = invite();
    template.components[1].parameters[0].text = "Pedro\nRF";
    expect(await errorCode(await send(template))).toBe(131009);
  });

  it("rejects a missing parameter", async () => {
    const template = invite();
    template.components[1].parameters.pop();
    expect(await errorCode(await send(template))).toBe(132000);
  });

  it("rejects a template that isn't in the registry", async () => {
    expect(await errorCode(await send({ ...invite(), name: "amigo_secreto_outro" }))).toBe(132001);
  });

  it("rejects the wrong language", async () => {
    expect(await errorCode(await send({ ...invite(), language: { code: "en_US" } }))).toBe(132001);
  });

  it("rejects an invite without its Flow token", async () => {
    const template = invite();
    template.components = template.components.filter((component) => component.type !== "button");
    expect(await errorCode(await send(template))).toBe(132000);

    const blank = templateMessage("amigo_secreto_confirmacao_r5", { organizador: "P", evento: "N", prazo: null });
    expect(await errorCode(await send(blank))).toBe(131008);
  });

  it("refuses a bad token the way Meta does", async () => {
    const response = await send(invite(), "wrong");
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe(190);
  });

  it("refuses another phone number", async () => {
    expect(await errorCode(await send(invite(), TEST_WHATSAPP.accessToken, "999"))).toBe(100);
  });

  it("can be scripted over HTTP", async () => {
    const base = new URL(stack.graphBaseUrl).origin;
    stack.simulator.reset();
    await fetch(`${base}/__sim/script`, {
      method: "POST",
      body: JSON.stringify({ scenario: "flow_throttled_132069_refused" }),
    });
    expect(await errorCode(await send(invite()))).toBe(132069);
    const sends = (await (await fetch(`${base}/__sim/sends`)).json()) as unknown[];
    expect(sends).toHaveLength(1);
  });
});

describe("checking headers against the definition", () => {
  const plain = { category: "UTILITY", language: "pt_BR", body: "O sorteio do amigo secreto {{evento}} foi realizado." } as const;
  const IMAGE: TemplateDefinition = { ...plain, header: { format: "IMAGE", link: "https://example.com/banner.jpg" } };
  const TEXT: TemplateDefinition = { ...plain, header: { format: "TEXT", text: "Aviso do sorteio" }, footer: "Mensagem automática" };

  const envelope = (template: unknown) => ({ messaging_product: "whatsapp", to: "5548999990001", type: "template", template });
  const check = (definition: TemplateDefinition, template: unknown) => checkSend(envelope(template), { novo: definition })?.code ?? null;
  const built = (definition: TemplateDefinition) => messageFor("novo", definition, { evento: "Natal" });
  const withHeader = (definition: TemplateDefinition, parameters: unknown[]) => {
    const message = built(definition);
    return {
      ...message,
      components: [{ type: "header", parameters }, ...message.components.filter((component) => component.type !== "header")],
    };
  };

  it("accepts what the sender builds, for either kind of header", () => {
    expect(check(IMAGE, built(IMAGE))).toBeNull();
    expect(check(TEXT, built(TEXT))).toBeNull();
  });

  it("accepts an uploaded image by its ID too", () => {
    expect(check(IMAGE, withHeader(IMAGE, [{ type: "image", image: { id: "123" } }]))).toBeNull();
  });

  it("refuses an image template sent without its image, the way Meta does", () => {
    expect(check(IMAGE, built(TEXT))).toBe(132012);
    expect(check(IMAGE, withHeader(IMAGE, [{ type: "text", text: "banner" }]))).toBe(132012);
  });

  it("refuses an image link Meta couldn't fetch", () => {
    expect(check(IMAGE, withHeader(IMAGE, [{ type: "image", image: { link: "/whatsapp/banner.jpg" } }]))).toBe(131009);
  });

  it("refuses header parameters on a template whose header takes none", () => {
    const image = [{ type: "image", image: { link: "https://example.com/banner.jpg" } }];
    expect(check(TEXT, withHeader(TEXT, image))).toBe(132000);
    expect(check(plain, withHeader(plain, image))).toBe(132000);
  });

  it("knows only the registry by default", () => {
    expect(checkSend(envelope(built(IMAGE)))?.code).toBe(132001);
  });
});

describe("the simulator stays out of production", () => {
  function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? sourceFiles(path) : [path];
    });
  }

  it("is excluded from the Docker build context", () => {
    expect(readFileSync(".dockerignore", "utf-8").split("\n")).toContain("dev");
  });

  it("takes the tests with it, since next build type-checks them and they import the simulator", () => {
    expect(readFileSync(".dockerignore", "utf-8").split("\n")).toContain("tests");
  });

  it("is never imported by application code", () => {
    const importers = sourceFiles("src")
      .filter((path) => /\.tsx?$/.test(path) && !path.endsWith(".test.ts"))
      .filter((path) => /from\s+["'][^"']*\bdev\/simulator/.test(readFileSync(path, "utf-8")));
    expect(importers).toEqual([]);
  });
});
