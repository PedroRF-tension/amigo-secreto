import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DRAFT_NAME = "amigo_secreto_formulario_rascunho";
const SCRIPT = "scripts/flow-draft.mts";
const APP_ID = "app-1";

type Json = Record<string, unknown>;

interface FakeMeta {
  tokenApp: string;
  flows: { id: string; name: string; status: string }[];
  status: string;
  validationErrors: Json[];
}

/** Stands in for Graph API and records every call, so a test can say what the script never touched. */
function startFakeGraph(meta: FakeMeta) {
  const calls: { method: string; path: string; body: string }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const path = pathname.replace(/^\/v26\.0\//, "");
    calls.push({ method: request.method ?? "", path, body: Buffer.concat(chunks).toString("utf-8") });

    const reply = (body: Json) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (path === "debug_token") return reply({ data: { app_id: meta.tokenApp, application: "App", type: "SYSTEM_USER" } });
    if (path === "waba-1/flows" && request.method === "GET") return reply({ data: meta.flows });
    if (path === "waba-1/flows" && request.method === "POST") return reply({ id: "draft-new", success: true });
    if (path.endsWith("/assets")) return reply({ success: true, validation_errors: meta.validationErrors });
    return reply({
      id: path,
      name: DRAFT_NAME,
      status: meta.status,
      json_version: "7.3",
      data_api_version: "4.0",
      validation_errors: meta.validationErrors,
      preview: { preview_url: "https://business.facebook.com/wa/manage/flows/x/preview/?token=abc", expires_at: "2026-12-01" },
    });
  });
  return { server, calls };
}

function runScript(graphBaseUrl: string, extraEnv: Record<string, string> = {}) {
  return new Promise<{ code: number | null; output: string }>((resolve) => {
    const child = spawn("npx", ["tsx", SCRIPT], {
      // Only what the script needs, so nothing from this machine's env can point it at real Meta.
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        GRAPH_BASE_URL: graphBaseUrl,
        WHATSAPP_ACCESS_TOKEN: "token",
        WHATSAPP_APP_ID: APP_ID,
        WHATSAPP_APP_SECRET: "secret",
        WHATSAPP_WABA_ID: "waba-1",
        ...extraEnv,
      },
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

describe("scripts/flow-draft.mts", () => {
  let meta: FakeMeta;
  let server: Server;
  let calls: { method: string; path: string; body: string }[];
  let graph: string;

  beforeEach(async () => {
    meta = { tokenApp: APP_ID, flows: [], status: "DRAFT", validationErrors: [] };
    ({ server, calls } = startFakeGraph(meta));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    graph = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v26.0`;
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const writes = () => calls.filter((call) => call.method !== "GET");

  it("refuses a token from any other app, before changing anything", async () => {
    meta.tokenApp = "someone-elses-app";
    const { code, output } = await runScript(graph);
    expect(code).not.toBe(0);
    expect(output).toContain("someone-elses-app");
    expect(writes()).toEqual([]);
  });

  it("creates the separate draft when it doesn't exist, uploads flow.json and prints the preview", async () => {
    const { code, output } = await runScript(graph);
    expect(code).toBe(0);

    expect(calls.find((call) => call.method === "POST" && call.path === "waba-1/flows")?.body).toContain(DRAFT_NAME);
    const upload = calls.find((call) => call.path === "draft-new/assets");
    expect(upload?.method).toBe("POST");
    expect(upload?.body).toContain("FLOW_JSON");
    expect(upload?.body).toContain('"routing_model"');

    expect(output).toContain("https://business.facebook.com/wa/manage/flows/x/preview/?token=abc");
    expect(output).toMatch(/no validation errors/i);
  });

  it("reuses the existing draft instead of creating another", async () => {
    meta.flows = [
      { id: "live", name: "amigo_secreto_formulario", status: "PUBLISHED" },
      { id: "draft-old", name: DRAFT_NAME, status: "DRAFT" },
    ];
    const { code } = await runScript(graph);
    expect(code).toBe(0);
    expect(writes().map((call) => call.path)).toEqual(["draft-old/assets"]);
  });

  it("prints Meta's validation errors and fails", async () => {
    meta.validationErrors = [
      {
        error: "INVALID_PROPERTY_VALUE",
        error_type: "FLOW_JSON_ERROR",
        message: "Invalid value found for property 'height'.",
        line_start: 12,
        column_start: 3,
        pointers: [{ path: "screens[0].layout.children[0].height" }],
      },
    ];
    const { code, output } = await runScript(graph);
    expect(code).not.toBe(0);
    expect(output).toContain("Invalid value found for property 'height'.");
    expect(output).toContain("screens[0].layout.children[0].height");
    // The preview still helps while fixing errors.
    expect(output).toContain("preview/?token=abc");
  });

  it("never touches a Flow with the draft's name that was published", async () => {
    meta.flows = [{ id: "draft-old", name: DRAFT_NAME, status: "PUBLISHED" }];
    const { code, output } = await runScript(graph);
    expect(code).not.toBe(0);
    expect(output).toContain("PUBLISHED");
    expect(writes()).toEqual([]);
  });

  it("never touches the live Flow, even if it carries the draft's name", async () => {
    meta.flows = [{ id: "the-live-flow", name: DRAFT_NAME, status: "DRAFT" }];
    const { code } = await runScript(graph, { WHATSAPP_FLOW_ID: "the-live-flow" });
    expect(code).not.toBe(0);
    expect(writes()).toEqual([]);
  });

  it("can't publish anything, and stays out of dev/, which the image build doesn't have", () => {
    const source = readFileSync(SCRIPT, "utf-8");
    expect(source).not.toMatch(/\/publish/);
    expect(source).not.toMatch(/from\s+["'][^"']*dev\//);
    expect(source).not.toMatch(/import\(["'][^"']*dev\//);
  });
});
