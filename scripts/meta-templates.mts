/**
 * Submits any template from the registry that Meta doesn't have yet, and touches nothing else: no key, webhook
 * or Flow, unlike meta-assets.mts. Safe to rerun, and run it again later to see what Meta decided.
 * Usage: npx tsx --env-file=.env.meta scripts/meta-templates.mts
 */
import { graphCaller, templatePayload, uploadHeaderImage, type Json } from "./lib/meta-assets";
import { TEMPLATES, type TemplateDefinition, type TemplateName } from "../src/whatsapp/templates";

const GRAPH = `${process.env.GRAPH_BASE_URL ?? "https://graph.facebook.com/v26.0"}`;

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing from the env file`);
  return value;
}

const token = need("WHATSAPP_ACCESS_TOKEN");
const appId = need("WHATSAPP_APP_ID");
const appSecret = need("WHATSAPP_APP_SECRET");
const wabaId = need("WHATSAPP_WABA_ID");
const flowId = process.env.WHATSAPP_FLOW_ID;

const call = graphCaller(GRAPH, token);

// The app, and nothing else: refuse to run with a token from any other app.
const { data: debug } = await call("GET", `debug_token?input_token=${encodeURIComponent(token)}`, undefined, `${appId}|${appSecret}`);
if (debug.app_id !== appId) throw new Error(`The token belongs to app ${debug.app_id}, not ${appId}`);

const list = async () =>
  (await call("GET", `${wabaId}/message_templates?fields=name,status,category,rejected_reason&limit=100`)).data as Json[];

const existing = await list();
for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
  if (existing.some((t) => t.name === name)) continue;
  const { header, button }: TemplateDefinition = TEMPLATES[name];
  if (button && !flowId) throw new Error(`${name} needs WHATSAPP_FLOW_ID`);
  const headerHandle = header?.format === "IMAGE" ? await uploadHeaderImage(GRAPH, appId, token, header.link) : undefined;
  const created = await call("POST", `${wabaId}/message_templates`, templatePayload(name, flowId, headerHandle));
  console.log(`- template ${name}: submitted, ${created.status}, ${created.category}`);
}

console.log("\nTemplates the app sends with:");
const templates = (await list()).filter((t) => t.name in TEMPLATES);
for (const t of templates) {
  console.log(`  ${t.name}: ${t.status}, ${t.category}${t.rejected_reason && t.rejected_reason !== "NONE" ? `, rejected: ${t.rejected_reason}` : ""}`);
}
const wrong = templates.filter((t) => t.category !== "UTILITY");
if (wrong.length > 0) {
  console.log(`\nSTOP: not UTILITY: ${wrong.map((t) => t.name).join(", ")}. The owner decides what happens next.`);
  process.exitCode = 2;
}
