/**
 * Asks Meta to validate flow.json, on a separate draft Flow that is never published and never sent.
 * Usage: npx tsx --env-file=<creds> scripts/flow-draft.mts
 *
 * Prints Meta's validation errors and a preview link per screen, and exits non-zero if there are errors.
 * The draft has no endpoint, so the previews show each screen filled with its `__example__` data, and tapping
 * a Footer goes nowhere. Walking the real thing needs the published Flow and a real invite.
 */
import { readFileSync } from "node:fs";

const GRAPH = process.env.GRAPH_BASE_URL ?? "https://graph.facebook.com/v26.0";
const DRAFT_NAME = "amigo_secreto_formulario_rascunho";

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing from the env file`);
  return value;
}

const token = need("WHATSAPP_ACCESS_TOKEN");
const appId = need("WHATSAPP_APP_ID");
const appSecret = need("WHATSAPP_APP_SECRET");
const wabaId = need("WHATSAPP_WABA_ID");
const liveFlowId = process.env.WHATSAPP_FLOW_ID;

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(method: string, path: string, body?: FormData | Json, auth = token): Promise<Json> {
  const isForm = body instanceof FormData;
  const response = await fetch(`${GRAPH}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${auth}`, ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const json = (await response.json()) as Json;
  if (json.error) {
    const { message, error_user_title: title, error_user_msg: detail, code } = json.error;
    throw new Error(`${method} ${path.split("?")[0]}: ${code} ${title ?? ""} ${detail ?? message}`);
  }
  return json;
}

// The app, and nothing else: refuse to run with a token from any other app.
const appToken = `${appId}|${appSecret}`;
const { data: debug } = await call("GET", `debug_token?input_token=${encodeURIComponent(token)}`, undefined, appToken);
if (debug.app_id !== appId) throw new Error(`The token belongs to app ${debug.app_id}, not ${appId}`);

const flowJson = readFileSync("src/whatsapp/flow/flow.json", "utf-8");

// The draft, and nothing else. Uploading to a published Flow would send it back to DRAFT, so refuse those outright.
const { data: flows } = await call("GET", `${wabaId}/flows?fields=id,name,status&limit=100`);
const existing = flows.find((flow: Json) => flow.name === DRAFT_NAME);
if (existing?.status && existing.status !== "DRAFT") {
  throw new Error(`Flow ${existing.id} is named ${DRAFT_NAME} but is ${existing.status}, so it stays untouched`);
}
if (existing && existing.id === liveFlowId) {
  throw new Error(`Flow ${existing.id} is the live Flow, so it stays untouched`);
}

let flowId: string;
if (existing) {
  flowId = existing.id;
  console.log(`- reusing draft ${flowId}`);
} else {
  const created = await call("POST", `${wabaId}/flows`, { name: DRAFT_NAME, categories: ["OTHER"] });
  flowId = created.id;
  console.log(`- created draft ${flowId}`);
}

const form = new FormData();
form.set("name", "flow.json");
form.set("asset_type", "FLOW_JSON");
form.set("file", new Blob([flowJson], { type: "application/json" }), "flow.json");
await call("POST", `${flowId}/assets`, form);
console.log(`- uploaded flow.json (${(flowJson.length / 1024).toFixed(0)} KB)`);

const fields = "id,name,status,json_version,data_api_version,validation_errors,preview.invalidate(false)";
const details = await call("GET", `${flowId}?fields=${fields}`);
console.log(`- ${details.name}: ${details.status}, Flow JSON ${details.json_version}, Data API ${details.data_api_version}`);

const errors: Json[] = details.validation_errors ?? [];
if (errors.length === 0) {
  console.log("\nNo validation errors.");
} else {
  console.log(`\n${errors.length} validation error(s):`);
  for (const { error, error_type: type, message, line_start: line, column_start: column, pointers = [] } of errors) {
    console.log(`  ${type}/${error} at ${line}:${column}: ${message}`);
    for (const { path } of pointers as Json[]) console.log(`    ${path}`);
  }
  console.log(`\nRaw:\n${JSON.stringify(errors, null, 2)}`);
}

const previewUrl: string | undefined = details.preview?.preview_url;
if (previewUrl) {
  console.log(`\nPreview, expires ${details.preview.expires_at}:\n  ${previewUrl}`);
  console.log("\nEach screen with its example data:");
  const { screens } = JSON.parse(flowJson) as { screens: { id: string; data?: Record<string, Json> }[] };
  const separator = previewUrl.includes("?") ? "&" : "?";
  for (const { id, data = {} } of screens) {
    const example = Object.fromEntries(Object.entries(data).map(([name, field]) => [name, field.__example__]));
    const payload = encodeURIComponent(JSON.stringify({ screen: id, data: example }));
    console.log(`  ${id}: ${previewUrl}${separator}flow_action=navigate&flow_action_payload=${payload}`);
  }
} else {
  console.log("\nMeta returned no preview link.");
}

if (errors.length > 0) process.exitCode = 1;
