import { FLOW_MESSAGE_BODY_MAX } from "../../../src/whatsapp/flow-message";
import { bodyParameters, TEMPLATES, type TemplateDefinition } from "../../../src/whatsapp/templates";

export interface Violation {
  code: number;
  message: string;
}

const violation = (code: number, message: string): Violation => ({ code, message });

/** Meta refuses these in a template parameter. */
const FORBIDDEN_TEXT = /[\n\r\t]| {5,}/;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** What Meta would refuse about a send, using the same registry as the sender. Null means it's fine. */
export function checkSend(body: unknown, templates: Record<string, TemplateDefinition> = TEMPLATES): Violation | null {
  if (!isObject(body)) return violation(100, "Corpo inválido");
  if (body.messaging_product !== "whatsapp") return violation(100, "messaging_product deve ser whatsapp");
  if (typeof body.to !== "string" || !/^\d{8,15}$/.test(body.to)) return violation(100, "Número inválido");
  const callbackData = body.biz_opaque_callback_data;
  if (typeof callbackData === "string" && callbackData.length > 512) {
    return violation(100, "biz_opaque_callback_data acima de 512 caracteres");
  }
  if (body.type === "interactive" && isObject(body.interactive)) return checkInteractiveFlow(body.interactive);
  if (body.type !== "template" || !isObject(body.template)) return violation(100, "Só envios de template ou de Flow");
  return checkTemplate(body.template, templates);
}

/** An interactive Flow message, as Meta's "Send a Flow" reference describes it. The window is checked by the server. */
function checkInteractiveFlow(interactive: Json): Violation | null {
  if (interactive.type !== "flow") return violation(100, "Só mensagens interativas de Flow");
  const body = isObject(interactive.body) ? interactive.body.text : undefined;
  if (typeof body !== "string" || !body.trim() || body.length > FLOW_MESSAGE_BODY_MAX) {
    return violation(100, "Corpo da mensagem de Flow inválido");
  }
  const footer = isObject(interactive.footer) ? interactive.footer.text : undefined;
  if (footer !== undefined && (typeof footer !== "string" || footer.length > 60)) return violation(100, "Rodapé inválido");

  const action = isObject(interactive.action) ? interactive.action : {};
  const parameters = isObject(action.parameters) ? action.parameters : {};
  if (action.name !== "flow") return violation(100, "action.name deve ser flow");
  if (parameters.flow_message_version !== "3") return violation(100, "flow_message_version deve ser 3");
  if (typeof parameters.flow_id !== "string" || !parameters.flow_id) return violation(100, "Falta o flow_id");
  if (typeof parameters.flow_token !== "string" || !parameters.flow_token) return violation(100, "Falta o flow_token");
  const cta = parameters.flow_cta;
  if (typeof cta !== "string" || !cta.trim() || cta.length > 20) return violation(100, "flow_cta inválido");
  if (parameters.flow_action !== "data_exchange") return violation(100, "flow_action deve ser data_exchange");
  return null;
}

function checkTemplate(template: Json, templates: Record<string, TemplateDefinition>): Violation | null {
  const name = template.name;
  if (typeof name !== "string" || !(name in templates)) return violation(132001, `Template desconhecido: ${String(name)}`);
  const definition = templates[name];
  if (!isObject(template.language) || template.language.code !== definition.language) {
    return violation(132001, `Template sem o idioma pedido: ${name}`);
  }

  const components = list(template.components).filter(isObject);
  const body = components.find((component) => component.type === "body");
  const parameters = list(body?.parameters).filter(isObject);
  const expected = bodyParameters(definition.body);
  if (parameters.length !== expected.length) {
    return violation(132000, `${name} espera ${expected.length} parâmetros, recebeu ${parameters.length}`);
  }
  for (const parameter of expected) {
    const given = parameters.find((candidate) => candidate.parameter_name === parameter);
    if (!given) return violation(132000, `Falta o parâmetro ${parameter}`);
    if (given.type !== "text" || typeof given.text !== "string" || given.text.trim() === "") {
      return violation(131008, `Parâmetro vazio: ${parameter}`);
    }
    if (FORBIDDEN_TEXT.test(given.text)) return violation(131009, `Parâmetro com quebra de linha: ${parameter}`);
  }

  return checkHeader(definition, components) ?? checkButton(definition, components);
}

/** A text header and a footer live on Meta and take no parameters, so only an image header appears in a send. */
function checkHeader(definition: TemplateDefinition, components: Json[]): Violation | null {
  const header = components.find((component) => component.type === "header");
  if (definition.header?.format !== "IMAGE") {
    return header ? violation(132000, "O cabeçalho deste template não recebe parâmetros") : null;
  }
  const parameter = list(header?.parameters).filter(isObject)[0];
  if (parameter?.type !== "image" || !isObject(parameter.image)) return violation(132012, "Falta a imagem do cabeçalho");
  if (typeof parameter.image.id === "string" && parameter.image.id !== "") return null;
  return URL.canParse(String(parameter.image.link)) ? null : violation(131009, "Link da imagem do cabeçalho inválido");
}

function checkButton(definition: TemplateDefinition, components: Json[]): Violation | null {
  const button = components.find((component) => component.type === "button");
  if (!definition.button) {
    return button ? violation(132000, "Este template não tem botão") : null;
  }
  if (!button || button.sub_type !== "flow" || button.index !== "0") {
    return violation(132000, "Falta o botão do Flow");
  }
  const action = list(button.parameters).filter(isObject)[0]?.action;
  if (!isObject(action) || typeof action.flow_token !== "string" || action.flow_token === "") {
    return violation(131008, "Botão do Flow sem flow_token");
  }
  return null;
}
