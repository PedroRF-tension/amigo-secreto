import { describe, expect, it } from "vitest";
import {
  messageFor,
  renderMessage,
  renderTemplate,
  sanitizeParameter,
  TEMPLATE_HEADER_IMAGE,
  TEMPLATES,
  templateMessage,
  templateParameters,
  type TemplateDefinition,
} from "./templates";

describe("template registry", () => {
  it("uses the agreed wording, as UTILITY in pt_BR", () => {
    expect(TEMPLATES.amigo_secreto_confirmacao_r5.body).toBe(
      "*Confirmação de participação*\n\n🎁 Sua participação no amigo secreto *{{evento}}* aguarda confirmação.\n\n👤 Organização: *{{organizador}}*\n📅 Data de encerramento: *{{prazo}}*\n\n👇 _Use o botão abaixo para confirmar._",
    );
    expect(TEMPLATES.amigo_secreto_resultado_r5.body).toBe(
      "*Resultado do sorteio*\n\n✅ O sorteio do amigo secreto *{{evento}}* foi realizado. Este resultado é individual.\n\n🎁 Você tirou: *{{nome}}*\n🎯 Modalidade: *{{variacao}}*\n💵 Faixa de preço: *{{faixa}}*\n📝 Observação: _{{observacao}}_\n\n🤫 _Guarde segredo até a troca de presentes._",
    );
    expect(TEMPLATES.amigo_secreto_fora_r5.body).toBe(
      "*Aviso do sorteio*\n\n✅ O sorteio do amigo secreto *{{evento}}* foi realizado.\n\n🎯 Modalidade escolhida: *{{variacao}}*\n\nℹ️ _Você não marcou essa modalidade, por isso não participa desta rodada._",
    );
    for (const template of Object.values(TEMPLATES)) {
      expect(template.category).toBe("UTILITY");
      expect(template.language).toBe("pt_BR");
    }
  });

  it("gives only the invite a Flow button that exchanges data", () => {
    expect(TEMPLATES.amigo_secreto_confirmacao_r5.button).toEqual({
      type: "FLOW",
      text: "Responder",
      flowAction: "data_exchange",
    });
    expect("button" in TEMPLATES.amigo_secreto_resultado_r5).toBe(false);
  });

  it("reads the parameters from the body, in order", () => {
    expect(templateParameters("amigo_secreto_confirmacao_r5")).toEqual(["evento", "organizador", "prazo"]);
    expect(templateParameters("amigo_secreto_fora_r5")).toEqual(["evento", "variacao"]);
  });
});

describe("sanitizeParameter", () => {
  it("removes line breaks and tabs and collapses runs of spaces", () => {
    expect(sanitizeParameter("evento", "  Natal\nda\r\n\tfamília     2026 ")).toBe("Natal da família 2026");
  });

  it("fills a blank deadline and observation with the agreed wording", () => {
    expect(sanitizeParameter("prazo", null)).toBe("sem prazo definido");
    expect(sanitizeParameter("prazo", "   ")).toBe("sem prazo definido");
    expect(sanitizeParameter("observacao", undefined)).toBe("Sem observações");
    expect(sanitizeParameter("observacao", "\n\n")).toBe("Sem observações");
  });

  it("never leaves any parameter empty", () => {
    for (const name of Object.keys(TEMPLATES) as (keyof typeof TEMPLATES)[]) {
      for (const parameter of templateParameters(name)) {
        expect(sanitizeParameter(parameter, " \n ")).not.toBe("");
      }
    }
  });
});

describe("templateMessage", () => {
  it("builds named body parameters and the Flow button's token", () => {
    expect(
      templateMessage(
        "amigo_secreto_confirmacao_r5",
        { organizador: "Pedro\nRF", evento: "Natal", prazo: null },
        { flowToken: "token-1" },
      ),
    ).toEqual({
      name: "amigo_secreto_confirmacao_r5",
      language: { code: "pt_BR" },
      components: [
        { type: "header", parameters: [{ type: "image", image: { link: TEMPLATE_HEADER_IMAGE } }] },
        {
          type: "body",
          parameters: [
            { type: "text", parameter_name: "evento", text: "Natal" },
            { type: "text", parameter_name: "organizador", text: "Pedro RF" },
            { type: "text", parameter_name: "prazo", text: "sem prazo definido" },
          ],
        },
        {
          type: "button",
          sub_type: "flow",
          index: "0",
          parameters: [{ type: "action", action: { flow_token: "token-1" } }],
        },
      ],
    });
  });

  it("sends no button for a template without one", () => {
    const message = templateMessage("amigo_secreto_fora_r5", { evento: "Natal", variacao: "Amigolate" });
    expect(message.components.map((component) => component.type)).toEqual(["header", "body"]);
  });
});

describe("a template with a header and a footer", () => {
  const plain = { category: "UTILITY", language: "pt_BR", body: "O sorteio do amigo secreto {{evento}} foi realizado." } as const;
  const VALUES = { evento: "Natal" };
  const TEXT: TemplateDefinition = { ...plain, header: { format: "TEXT", text: "Aviso do sorteio" }, footer: "Mensagem automática" };
  const IMAGE: TemplateDefinition = { ...plain, header: { format: "IMAGE", link: "https://example.com/banner.jpg" }, footer: "Mensagem automática" };

  it("sends the link of an image header ahead of the body", () => {
    expect(messageFor("com_imagem", IMAGE, VALUES).components).toEqual([
      { type: "header", parameters: [{ type: "image", image: { link: "https://example.com/banner.jpg" } }] },
      { type: "body", parameters: [{ type: "text", parameter_name: "evento", text: "Natal" }] },
    ]);
  });

  it("sends nothing for a text header or a footer, which Meta already holds and take no parameters", () => {
    expect(messageFor("com_texto", TEXT, VALUES).components.map((component) => component.type)).toEqual(["body"]);
  });

  it("puts a Flow button after everything else", () => {
    const withButton: TemplateDefinition = { ...IMAGE, button: { type: "FLOW", text: "Responder", flowAction: "data_exchange" } };
    const message = messageFor("com_botao", withButton, VALUES, { flowToken: "token-1" });
    expect(message.components.map((component) => component.type)).toEqual(["header", "body", "button"]);
  });

  it("carries the template's name and language", () => {
    const message = messageFor("com_texto", TEXT, VALUES);
    expect(message.name).toBe("com_texto");
    expect(message.language).toEqual({ code: "pt_BR" });
  });

  it("reads as header, body and footer", () => {
    expect(renderMessage(TEXT, messageFor("com_texto", TEXT, VALUES))).toBe(
      "Aviso do sorteio\n\nO sorteio do amigo secreto Natal foi realizado.\n\nMensagem automática",
    );
  });

  it("has no text to read in an image header", () => {
    expect(renderMessage(IMAGE, messageFor("com_imagem", IMAGE, VALUES))).toBe(
      "O sorteio do amigo secreto Natal foi realizado.\n\nMensagem automática",
    );
  });
});

describe("renderTemplate", () => {
  it("shows the text the person reads", () => {
    const message = templateMessage("amigo_secreto_fora_r5", { evento: "Natal", variacao: "Amigolate" });
    expect(renderTemplate(message)).toBe(
      "*Aviso do sorteio*\n\n✅ O sorteio do amigo secreto *Natal* foi realizado.\n\n🎯 Modalidade escolhida: *Amigolate*\n\nℹ️ _Você não marcou essa modalidade, por isso não participa desta rodada._\n\nMensagem automática do amigo secreto",
    );
  });
});
