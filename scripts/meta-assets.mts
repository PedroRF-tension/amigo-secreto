/**
 * Connects the deployed app to Meta. Safe to rerun: each step checks before it changes anything.
 * Usage: npx tsx --env-file=.env.meta scripts/meta-assets.mts
 *
 * Keep .env.meta out of .env.local: Next and the test commands load that one automatically, and they
 * must never be able to reach real Meta.
 */
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { graphCaller, sameJson, templatePayload, uploadHeaderImage, WEBHOOK_FIELDS, type Json } from "./lib/meta-assets";
import { TEMPLATES, type TemplateDefinition, type TemplateName } from "../src/whatsapp/templates";

const GRAPH = `${process.env.GRAPH_BASE_URL ?? "https://graph.facebook.com/v26.0"}`;
const SITE = process.env.SITE_URL ?? "https://amigosecreto.tension.cloud";
const FLOW_NAME = "amigo_secreto_formulario";

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing from the env file`);
  return value;
}

const token = need("WHATSAPP_ACCESS_TOKEN");
const appId = need("WHATSAPP_APP_ID");
const appSecret = need("WHATSAPP_APP_SECRET");
const wabaId = need("WHATSAPP_WABA_ID");
const phoneId = need("WHATSAPP_PHONE_NUMBER_ID");
const verifyToken = need("WHATSAPP_WEBHOOK_VERIFY_TOKEN");
const privateKey = Buffer.from(need("WHATSAPP_FLOW_PRIVATE_KEY_BASE64"), "base64").toString("utf-8");

const call = graphCaller(GRAPH, token);

const step = (message: string) => console.log(`- ${message}`);

// The app, and nothing else: refuse to run with a token from any other app.
const appToken = `${appId}|${appSecret}`;
const { data: debug } = await call("GET", `debug_token?input_token=${encodeURIComponent(token)}`, undefined, appToken);
if (debug.app_id !== appId) throw new Error(`The token belongs to app ${debug.app_id}, not ${appId}`);
step(`token: ${debug.application}, ${debug.type}, expires ${debug.expires_at ? new Date(debug.expires_at * 1000).toISOString().slice(0, 10) : "never"}`);

const phone = await call("GET", `${phoneId}?fields=display_phone_number,status,platform_type,verified_name,name_status`);
step(`number: ${phone.display_phone_number}, ${phone.status}, ${phone.platform_type}, name "${phone.verified_name}" ${phone.name_status}`);
if (phone.status !== "CONNECTED") throw new Error("The number isn't registered");

// Encryption key.
const { data: keys } = await call("GET", `${phoneId}/whatsapp_business_encryption`);
const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString();
if (keys[0]?.business_public_key?.trim() !== publicKey.trim() || keys[0]?.business_public_key_signature_status !== "VALID") {
  await call("POST", `${phoneId}/whatsapp_business_encryption`, new URLSearchParams({ business_public_key: publicKey }));
  step("encryption key: uploaded");
} else step("encryption key: already valid");

// Webhook, on this app only.
const callbackUrl = `${SITE}/api/whatsapp/webhook`;
const { data: subscriptions } = await call("GET", `${appId}/subscriptions`, undefined, appToken);
const current = subscriptions.find((s: Json) => s.object === "whatsapp_business_account");
const currentFields = (current?.fields ?? []).map((f: Json) => f.name);
if (current?.callback_url !== callbackUrl || !WEBHOOK_FIELDS.every((f) => currentFields.includes(f))) {
  await call(
    "POST",
    `${appId}/subscriptions`,
    new URLSearchParams({
      object: "whatsapp_business_account",
      callback_url: callbackUrl,
      verify_token: verifyToken,
      fields: WEBHOOK_FIELDS.join(","),
    }),
    appToken,
  );
  step(`webhook: set to ${callbackUrl}`);
} else step("webhook: already set");

const { data: subscribed } = await call("GET", `${wabaId}/subscribed_apps`);
const others = subscribed.filter((s: Json) => s.whatsapp_business_api_data?.id !== appId);
if (others.length > 0) step(`WARNING: other apps on this WABA: ${others.map((s: Json) => s.whatsapp_business_api_data?.name).join(", ")}`);
if (!subscribed.some((s: Json) => s.whatsapp_business_api_data?.id === appId)) {
  await call("POST", `${wabaId}/subscribed_apps`);
  step("WABA: app subscribed");
} else step("WABA: app already subscribed");

// Flow.
const flowJson = JSON.parse(readFileSync("src/whatsapp/flow/flow.json", "utf-8"));
const { data: flows } = await call("GET", `${wabaId}/flows?fields=id,name,status`);
let flow = flows.find((f: Json) => f.name === FLOW_NAME);
if (!flow) {
  flow = await call("POST", `${wabaId}/flows`, { name: FLOW_NAME, categories: ["OTHER"], flow_json: JSON.stringify(flowJson), publish: false });
  flow.status = "DRAFT";
  step(`Flow: created ${flow.id}`);
}
const flowId: string = flow.id;
if (process.env.WHATSAPP_FLOW_ID && process.env.WHATSAPP_FLOW_ID !== flowId) {
  throw new Error(`Env says Flow ${process.env.WHATSAPP_FLOW_ID}, Meta has ${flowId}`);
}

const { data: assets } = await call("GET", `${flowId}/assets`);
const remote = assets[0]?.download_url ? await (await fetch(assets[0].download_url)).json() : null;
if (!sameJson(remote, flowJson)) {
  // Meta takes this on a published Flow too, keeping its ID, so templates still point at it. It goes back
  // to DRAFT until the publish below, and messages already sent keep the version they carry.
  const form = new FormData();
  form.set("name", "flow.json");
  form.set("asset_type", "FLOW_JSON");
  form.set("file", new Blob([JSON.stringify(flowJson)], { type: "application/json" }), "flow.json");
  await call("POST", `${flowId}/assets`, form);
  step("Flow: uploaded the current flow.json");
} else step("Flow: matches flow.json");

const endpointUri = `${SITE}/api/whatsapp/flow`;
const details = await call("GET", `${flowId}?fields=status,validation_errors,endpoint_uri,application`);
if (details.endpoint_uri !== endpointUri || details.application?.id !== appId) {
  await call("POST", flowId, { endpoint_uri: endpointUri, application_id: appId });
  step(`Flow: endpoint set to ${endpointUri}, app ${appId}`);
} else step("Flow: endpoint and app already set");

if (details.validation_errors?.length) {
  throw new Error(`Flow has validation errors: ${JSON.stringify(details.validation_errors)}`);
}
if (details.status === "DRAFT") {
  await call("POST", `${flowId}/publish`);
  step("Flow: published");
} else step(`Flow: already ${details.status}`);

// Templates, including the invite now that the Flow is published.
const { data: existing } = await call("GET", `${wabaId}/message_templates?fields=name,status,category,rejected_reason&limit=50`);
for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
  if (existing.some((t: Json) => t.name === name)) continue;
  const { header }: TemplateDefinition = TEMPLATES[name];
  const headerHandle = header?.format === "IMAGE" ? await uploadHeaderImage(GRAPH, appId, token, header.link) : undefined;
  const created = await call("POST", `${wabaId}/message_templates`, templatePayload(name, flowId, headerHandle));
  step(`template ${name}: submitted, ${created.status}, ${created.category}`);
}

const { data: templates } = await call("GET", `${wabaId}/message_templates?fields=name,status,category,rejected_reason&limit=50`);
console.log("\nTemplates:");
for (const t of templates) console.log(`  ${t.name}: ${t.status}, ${t.category}${t.rejected_reason !== "NONE" ? `, rejected: ${t.rejected_reason}` : ""}`);
// Only what the app sends with: a candidate going MARKETING is the experiment's result, not a go-live failure.
const wrong = templates.filter((t: Json) => t.name in TEMPLATES && t.category !== "UTILITY");
if (wrong.length > 0) {
  console.log(`\nSTOP: not UTILITY: ${wrong.map((t: Json) => t.name).join(", ")}. The owner decides what happens next.`);
  process.exitCode = 2;
}

const final = await call("GET", `${flowId}?fields=status,endpoint_uri,application,health_status`);
console.log(`\nFlow ${flowId}: ${final.status}, app ${final.application?.name}, ${final.endpoint_uri}`);
console.log(`can send: ${final.health_status?.can_send_message}`);
