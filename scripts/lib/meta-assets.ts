import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { bodyParameters, TEMPLATES, type ParameterName, type TemplateDefinition, type TemplateName } from "../../src/whatsapp/templates";

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A Graph API call that throws on Meta's errors, without ever putting the query string in the message. */
export function graphCaller(graph: string, token: string) {
  return async function call(method: string, path: string, body?: BodyInit | Json, auth = token): Promise<Json> {
    const isForm = body instanceof FormData || body instanceof URLSearchParams;
    const response = await fetch(`${graph}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${auth}`, ...(body && !isForm ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : isForm ? (body as BodyInit) : JSON.stringify(body),
    });
    const json = (await response.json()) as Json;
    if (json.error) throw new Error(`${method} ${path.split("?")[0]}: ${describeError(json.error)}`);
    return json;
  };
}

function describeError({ code, error_user_msg: detail, error_user_title: title, message }: Json): string {
  return `${code} ${title ?? ""} ${detail ?? message}`;
}

/**
 * Uploads the file behind an image header through the Resumable Upload API, for the handle a template needs as
 * its example. The file is the one served from `public/` at the header's link, so what Meta reviews is what
 * people get. This API takes the token in the query string and then as "OAuth", not as a bearer token.
 */
export async function uploadHeaderImage(graph: string, appId: string, token: string, link: string): Promise<string> {
  const path = new URL(link).pathname;
  const file = readFileSync(`public${path}`);
  const query = new URLSearchParams({
    file_name: basename(path),
    file_length: String(file.length),
    file_type: "image/jpeg",
    access_token: token,
  });
  const session = (await (await fetch(`${graph}/${appId}/uploads?${query}`, { method: "POST" })).json()) as Json;
  if (session.error) throw new Error(`POST ${appId}/uploads: ${describeError(session.error)}`);

  const uploaded = (await (
    await fetch(`${graph}/${session.id}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${token}`, file_offset: "0" },
      body: new Uint8Array(file),
    })
  ).json()) as Json;
  if (uploaded.error) throw new Error(`POST upload session: ${describeError(uploaded.error)}`);
  return uploaded.h;
}

/** What Meta's reviewers read in place of each parameter. */
const SAMPLES: Record<ParameterName, string> = {
  organizador: "Pedro",
  evento: "Natal da família",
  prazo: "20/12, 18:00",
  nome: "Ana Souza",
  variacao: "Amigolate",
  faixa: "R$ 50 a R$ 100",
  observacao: "Alergia a amendoim",
};

/** The creation request for any definition. Header, body, footer and buttons, in the order Meta documents. */
export function definitionPayload(name: string, template: TemplateDefinition, assets: { flowId?: string; headerHandle?: string } = {}) {
  const components: unknown[] = [];
  if (template.header?.format === "TEXT") {
    components.push({ type: "HEADER", format: "TEXT", text: template.header.text });
  }
  if (template.header?.format === "IMAGE") {
    if (!assets.headerHandle) throw new Error(`${name} needs an uploaded header image`);
    components.push({ type: "HEADER", format: "IMAGE", example: { header_handle: [assets.headerHandle] } });
  }
  components.push({
    type: "BODY",
    text: template.body,
    example: {
      body_text_named_params: bodyParameters(template.body).map((parameter) => ({
        param_name: parameter,
        example: SAMPLES[parameter],
      })),
    },
  });
  if (template.footer) components.push({ type: "FOOTER", text: template.footer });
  if (template.button) {
    if (!assets.flowId) throw new Error(`${name} needs a published Flow`);
    components.push({
      type: "BUTTONS",
      buttons: [
        { type: template.button.type, text: template.button.text, flow_id: assets.flowId, flow_action: template.button.flowAction },
      ],
    });
  }
  return { name, language: template.language, category: template.category, parameter_format: "NAMED", components };
}

/** Built from the registry the app sends with, so what Meta approves can't drift from what we send. */
export function templatePayload(name: TemplateName, flowId?: string, headerHandle?: string) {
  return definitionPayload(name, TEMPLATES[name], { flowId, headerHandle });
}

/** Everything the app needs from Meta. Fields it doesn't handle are acknowledged and ignored. */
export const WEBHOOK_FIELDS = ["messages", "message_template_status_update", "template_category_update", "flows"];

/** Compares two Flow definitions regardless of key order. */
export function sameJson(a: unknown, b: unknown): boolean {
  const stable = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(stable)
      : value && typeof value === "object"
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
              .sort(([x], [y]) => x.localeCompare(y))
              .map(([key, inner]) => [key, stable(inner)]),
          )
        : value;
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}
