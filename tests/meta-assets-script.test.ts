import { spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WEBHOOK_FIELDS } from "../scripts/lib/meta-assets";
import { TEMPLATES } from "../src/whatsapp/templates";

const SITE = "https://amigosecreto.tension.cloud";
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

/** Everything the script reads, for an account already set up, so all it should find to do is the templates. */
function fakeGraph(existingTemplates: string[]) {
  const templates = [...existingTemplates];
  const writes: { path: string; body: { name?: string; components?: { type: string }[] } }[] = [];
  const answers: Record<string, unknown> = {
    "/debug_token": { data: { app_id: "app", application: "App", type: "SYSTEM_USER", expires_at: 0 } },
    "/phone": { display_phone_number: "55", status: "CONNECTED", platform_type: "CLOUD_API", verified_name: "A", name_status: "APPROVED" },
    "/phone/whatsapp_business_encryption": { data: [{ business_public_key: publicKey, business_public_key_signature_status: "VALID" }] },
    "/app/subscriptions": {
      data: [
        {
          object: "whatsapp_business_account",
          callback_url: `${SITE}/api/whatsapp/webhook`,
          fields: WEBHOOK_FIELDS.map((name) => ({ name })),
        },
      ],
    },
    "/waba/subscribed_apps": { data: [{ whatsapp_business_api_data: { id: "app", name: "App" } }] },
    "/waba/flows": { data: [{ id: "flow", name: "amigo_secreto_formulario", status: "PUBLISHED" }] },
    "/flow": {
      status: "PUBLISHED",
      validation_errors: [],
      endpoint_uri: `${SITE}/api/whatsapp/flow`,
      application: { id: "app", name: "App" },
      health_status: { can_send_message: "AVAILABLE" },
    },
    "/flow.json": JSON.parse(readFileSync("src/whatsapp/flow/flow.json", "utf-8")),
  };

  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = new URL(request.url ?? "/", "http://graph").pathname;
      const reply = (body: unknown) => {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (request.method === "POST") {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf-8") || "{}");
        writes.push({ path, body });
        if (body.name) templates.push(body.name);
        return reply({ id: "new", status: "PENDING", category: "UTILITY" });
      }
      if (path === "/waba/message_templates") {
        return reply({ data: templates.map((name) => ({ name, status: "APPROVED", category: "UTILITY", rejected_reason: "NONE" })) });
      }
      if (path === "/flow/assets") {
        const { port } = server.address() as AddressInfo;
        return reply({ data: [{ download_url: `http://127.0.0.1:${port}/flow.json` }] });
      }
      return reply(answers[path] ?? { error: { code: 404, message: `Nothing at ${path}` } });
    });
  });

  return {
    writes,
    listen: () =>
      new Promise<string>((resolve) => {
        server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      }),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** The real script, with only this env: GRAPH_BASE_URL is what keeps it away from real Meta. */
function runScript(graphBaseUrl: string): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const script = spawn("node_modules/.bin/tsx", ["scripts/meta-assets.mts"], {
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        GRAPH_BASE_URL: graphBaseUrl,
        WHATSAPP_ACCESS_TOKEN: "token",
        WHATSAPP_APP_ID: "app",
        WHATSAPP_APP_SECRET: "secret",
        WHATSAPP_WABA_ID: "waba",
        WHATSAPP_PHONE_NUMBER_ID: "phone",
        WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify",
        WHATSAPP_FLOW_ID: "flow",
        WHATSAPP_FLOW_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64"),
      },
    });
    let output = "";
    script.stdout.on("data", (chunk: Buffer) => (output += chunk));
    script.stderr.on("data", (chunk: Buffer) => (output += chunk));
    script.on("close", (code) => resolve({ code, output }));
  });
}

describe("scripts/meta-assets.mts on the live account", () => {
  const older = Object.keys(TEMPLATES).filter((name) => name !== "amigo_secreto_recebida");
  let graph: ReturnType<typeof fakeGraph>;

  afterEach(() => graph.close());

  it("submits only the new template, with no header, and uploads no image", async () => {
    graph = fakeGraph(older);
    const { code, output } = await runScript(await graph.listen());

    expect(output).toContain("template amigo_secreto_recebida: submitted");
    expect(code).toBe(0);
    expect(graph.writes.map(({ path, body }) => [path, body.name])).toEqual([["/waba/message_templates", "amigo_secreto_recebida"]]);
    expect(graph.writes[0].body.components?.map((component) => component.type)).toEqual(["BODY", "FOOTER"]);
  }, 30_000);

  it("changes nothing once the new template is there too", async () => {
    graph = fakeGraph(Object.keys(TEMPLATES));
    const { code } = await runScript(await graph.listen());

    expect(code).toBe(0);
    expect(graph.writes).toEqual([]);
  }, 30_000);
});
