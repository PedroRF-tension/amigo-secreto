import { describe, expect, it } from "vitest";
import { definitionPayload, sameJson, templatePayload } from "../scripts/lib/meta-assets";
import { TEMPLATES, templateParameters, type TemplateDefinition, type TemplateName } from "../src/whatsapp/templates";

describe("templatePayload", () => {
  it("submits exactly the registry's wording, as UTILITY with named parameters", () => {
    for (const name of Object.keys(TEMPLATES) as TemplateName[]) {
      const payload = templatePayload(name, "flow-1", "handle-1");
      const body = (payload.components as { type: string }[]).find((component) => component.type === "BODY") as unknown as {
        text: string;
        example: { body_text_named_params: { param_name: string; example: string }[] };
      };
      expect(payload.category).toBe("UTILITY");
      expect(payload.parameter_format).toBe("NAMED");
      expect(body.text).toBe(TEMPLATES[name].body);
      expect(body.example.body_text_named_params.map((p) => p.param_name)).toEqual(templateParameters(name));
      expect(body.example.body_text_named_params.every((p) => p.example.length > 0)).toBe(true);
    }
  });

  it("gives only the invite a Flow button, pointing at the given Flow", () => {
    expect(templatePayload("amigo_secreto_confirmacao_r5", "flow-1", "handle-1").components.at(-1)).toEqual({
      type: "BUTTONS",
      buttons: [{ type: "FLOW", text: "Responder", flow_id: "flow-1", flow_action: "data_exchange" }],
    });
    expect(
      (templatePayload("amigo_secreto_resultado_r5", undefined, "handle-1").components as { type: string }[]).map((component) => component.type),
    ).toEqual(["HEADER", "BODY", "FOOTER"]);
  });

  it("builds the Answer's confirmation with no Flow and no uploaded header", () => {
    expect(templatePayload("amigo_secreto_recebida")).toEqual({
      name: "amigo_secreto_recebida",
      language: "pt_BR",
      category: "UTILITY",
      parameter_format: "NAMED",
      components: [
        {
          type: "BODY",
          text: "*Resposta recebida*\n\n✅ Sua resposta para o amigo secreto *{{evento}}* foi registrada.\n\n_Avisaremos por aqui quando o sorteio for feito._",
          example: { body_text_named_params: [{ param_name: "evento", example: "Natal da família" }] },
        },
        { type: "FOOTER", text: "Mensagem automática do amigo secreto" },
      ],
    });
  });

  it("refuses to build the invite without a Flow", () => {
    expect(() => templatePayload("amigo_secreto_confirmacao_r5", undefined, "handle-1")).toThrow(/Flow/);
  });
});

describe("definitionPayload", () => {
  const plain = { category: "UTILITY", language: "pt_BR", body: "O sorteio do amigo secreto {{evento}} foi realizado." } as const;
  const BODY = {
    type: "BODY",
    text: plain.body,
    example: { body_text_named_params: [{ param_name: "evento", example: "Natal da família" }] },
  };

  it("adds a text header ahead of the body, and a footer after it", () => {
    const definition: TemplateDefinition = { ...plain, header: { format: "TEXT", text: "Aviso do sorteio" }, footer: "Mensagem automática" };
    expect(definitionPayload("com_texto", definition).components).toEqual([
      { type: "HEADER", format: "TEXT", text: "Aviso do sorteio" },
      BODY,
      { type: "FOOTER", text: "Mensagem automática" },
    ]);
  });

  it("gives an image header the uploaded handle as its example, not the link", () => {
    const definition: TemplateDefinition = { ...plain, header: { format: "IMAGE", link: "https://example.com/banner.jpg" } };
    expect(definitionPayload("com_imagem", definition, { headerHandle: "4::handle" }).components).toEqual([
      { type: "HEADER", format: "IMAGE", example: { header_handle: ["4::handle"] } },
      BODY,
    ]);
  });

  it("refuses to build an image header without a handle", () => {
    const definition: TemplateDefinition = { ...plain, header: { format: "IMAGE", link: "https://example.com/banner.jpg" } };
    expect(() => definitionPayload("com_imagem", definition)).toThrow();
  });

  it("puts a Flow button last", () => {
    const definition: TemplateDefinition = {
      ...plain,
      header: { format: "TEXT", text: "Aviso do sorteio" },
      footer: "Mensagem automática",
      button: { type: "FLOW", text: "Responder", flowAction: "data_exchange" },
    };
    const types = definitionPayload("com_botao", definition, { flowId: "flow-1" }).components.map((c) => (c as { type: string }).type);
    expect(types).toEqual(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
  });

  it("uses the name it's given", () => {
    expect(definitionPayload("outro_nome", plain).name).toBe("outro_nome");
  });
});

describe("sameJson", () => {
  it("ignores key order but not values", () => {
    expect(sameJson({ a: 1, b: [{ c: 2, d: 3 }] }, { b: [{ d: 3, c: 2 }], a: 1 })).toBe(true);
    expect(sameJson({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameJson({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
  });
});
