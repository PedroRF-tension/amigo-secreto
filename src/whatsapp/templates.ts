/** The banner for an image header. Meta fetches it from here at send time, so it must stay public. */
export const TEMPLATE_HEADER_IMAGE = "https://amigosecreto.tension.cloud/whatsapp/template-header.jpg";

export interface TemplateDefinition {
  category: "UTILITY";
  language: "pt_BR";
  /**
   * Meta allows one header per template. A text header takes no parameters here, so nothing about a person
   * can reach the part a lock screen always shows.
   */
  header?: { format: "TEXT"; text: string } | { format: "IMAGE"; link: string };
  body: string;
  footer?: string;
  button?: { type: "FLOW"; text: string; flowAction: "data_exchange" };
}

/**
 * The message templates, shared by the sender and the simulator so the two can't disagree. Going live
 * creates exactly these on Meta. Names end in the step of the experiment that produced them (docs/adr/0005):
 * Meta keeps deleted names for a while, so renaming means resubmitting under a new one.
 */
export const TEMPLATES = {
  amigo_secreto_confirmacao_r5: {
    category: "UTILITY",
    language: "pt_BR",
    header: { format: "IMAGE", link: TEMPLATE_HEADER_IMAGE },
    body: "*Confirmação de participação*\n\n🎁 Sua participação no amigo secreto *{{evento}}* aguarda confirmação.\n\n👤 Organização: *{{organizador}}*\n📅 Data de encerramento: *{{prazo}}*\n\n👇 _Use o botão abaixo para confirmar._",
    footer: "Mensagem automática do amigo secreto",
    button: { type: "FLOW", text: "Responder", flowAction: "data_exchange" },
  },
  amigo_secreto_resultado_r5: {
    category: "UTILITY",
    language: "pt_BR",
    header: { format: "IMAGE", link: TEMPLATE_HEADER_IMAGE },
    body: "*Resultado do sorteio*\n\n✅ O sorteio do amigo secreto *{{evento}}* foi realizado. Este resultado é individual.\n\n🎁 Você tirou: *{{nome}}*\n🎯 Modalidade: *{{variacao}}*\n💵 Faixa de preço: *{{faixa}}*\n📝 Observação: _{{observacao}}_\n\n🤫 _Guarde segredo até a troca de presentes._",
    footer: "Mensagem automática do amigo secreto",
  },
  amigo_secreto_fora_r5: {
    category: "UTILITY",
    language: "pt_BR",
    header: { format: "IMAGE", link: TEMPLATE_HEADER_IMAGE },
    body: "*Aviso do sorteio*\n\n✅ O sorteio do amigo secreto *{{evento}}* foi realizado.\n\n🎯 Modalidade escolhida: *{{variacao}}*\n\nℹ️ _Você não marcou essa modalidade, por isso não participa desta rodada._",
    footer: "Mensagem automática do amigo secreto",
  },
  amigo_secreto_inicio: {
    category: "UTILITY",
    language: "pt_BR",
    header: { format: "IMAGE", link: TEMPLATE_HEADER_IMAGE },
    body: "*Início da revelação*\n\n🎁 No amigo secreto *{{evento}}*, quem começa a revelação é *{{nome}}*.\n\n🔁 Quem começa revela quem tirou e entrega o presente. Quem recebe continua, até a roda fechar.\n\n_Aguarde a sua vez._",
    footer: "Mensagem automática do amigo secreto",
  },
  amigo_secreto_recebida: {
    category: "UTILITY",
    language: "pt_BR",
    body: "*Resposta recebida*\n\n✅ Sua resposta para o amigo secreto *{{evento}}* foi registrada.\n\n_Avisaremos por aqui quando o sorteio for feito._",
    footer: "Mensagem automática do amigo secreto",
  },
} as const satisfies Record<string, TemplateDefinition>;

export type TemplateName = keyof typeof TEMPLATES;

type ParametersIn<Body extends string> = Body extends `${string}{{${infer Name}}}${infer Rest}`
  ? Name | ParametersIn<Rest>
  : never;

/** Every {{name}} in every template. */
export type ParameterName = ParametersIn<(typeof TEMPLATES)[TemplateName]["body"]>;

/** What each template needs. A blank value is fine: it gets its filler. */
export type TemplateValues<Name extends TemplateName> = Record<
  ParametersIn<(typeof TEMPLATES)[Name]["body"]>,
  string | null | undefined
>;

/** Meta rejects empty parameters, so a blank always becomes one of these. */
const BLANK_FILLER: Record<ParameterName, string> = {
  organizador: "A organização",
  evento: "sem nome",
  prazo: "sem prazo definido",
  nome: "não informado",
  variacao: "não informada",
  faixa: "não informada",
  observacao: "Sem observações",
};

const PARAMETER = /\{\{(\w+)\}\}/g;

/** Every {{name}} in a body, in order. */
export function bodyParameters(body: string): ParameterName[] {
  return [...body.matchAll(PARAMETER)].map((match) => match[1] as ParameterName);
}

export function templateParameters(name: TemplateName): ParameterName[] {
  return bodyParameters(TEMPLATES[name].body);
}

/** Meta rejects line breaks, tabs and long runs of spaces, and people type all of those. */
export function sanitizeParameter(name: ParameterName, value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim() || BLANK_FILLER[name];
}

export interface BodyParameter {
  type: "text";
  parameter_name: string;
  text: string;
}

export type TemplateComponent =
  | { type: "header"; parameters: [{ type: "image"; image: { link: string } }] }
  | { type: "body"; parameters: BodyParameter[] }
  | {
      type: "button";
      sub_type: "flow";
      index: "0";
      parameters: [{ type: "action"; action: { flow_token: string } }];
    };

/** The `template` object of a Graph API send. */
export interface TemplateMessage<Name extends string = TemplateName> {
  name: Name;
  language: { code: string };
  components: TemplateComponent[];
}

/** The message for any definition. Text headers and footers live on Meta, so only an image header is sent. */
export function messageFor<Name extends string>(
  name: Name,
  template: TemplateDefinition,
  values: Partial<Record<ParameterName, string | null | undefined>>,
  options: { flowToken?: string } = {},
): TemplateMessage<Name> {
  const parameters = bodyParameters(template.body).map((parameter) => ({
    type: "text" as const,
    parameter_name: parameter,
    text: sanitizeParameter(parameter, values[parameter]),
  }));
  const components: TemplateComponent[] = [];
  if (template.header?.format === "IMAGE") {
    components.push({ type: "header", parameters: [{ type: "image", image: { link: template.header.link } }] });
  }
  components.push({ type: "body", parameters });
  if (template.button) {
    components.push({
      type: "button",
      sub_type: "flow",
      index: "0",
      parameters: [{ type: "action", action: { flow_token: options.flowToken ?? "" } }],
    });
  }
  return { name, language: { code: template.language }, components };
}

export function templateMessage<Name extends TemplateName>(
  name: Name,
  values: TemplateValues<Name>,
  options: { flowToken?: string } = {},
): TemplateMessage {
  return messageFor(name, TEMPLATES[name], values, options);
}

/** The text a person reads in a message built from this definition. */
export function renderMessage(template: TemplateDefinition, message: TemplateMessage<string>): string {
  const body = message.components.find((component) => component.type === "body");
  const parameters = body?.type === "body" ? body.parameters : [];
  const text = template.body.replace(
    PARAMETER,
    (_, name: string) => parameters.find((parameter) => parameter.parameter_name === name)?.text ?? "",
  );
  const header = template.header?.format === "TEXT" ? template.header.text : null;
  return [header, text, template.footer].filter(Boolean).join("\n\n");
}

/** The text the person reads, for the simulator. */
export function renderTemplate(message: TemplateMessage): string {
  return renderMessage(TEMPLATES[message.name], message);
}
