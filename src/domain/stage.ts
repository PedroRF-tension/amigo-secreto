/** The Event lifecycle, in order. */
export const STAGES = ["draft", "collecting", "closed", "drawn"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  draft: "Rascunho",
  collecting: "Formulário aberto",
  closed: "Apuração",
  drawn: "Sorteado",
};

/** Shorter, for the stage header on a phone. */
export const STAGE_SHORT_LABEL: Record<Stage, string> = {
  draft: "Rascunho",
  collecting: "Respostas",
  closed: "Apuração",
  drawn: "Sorteio",
};

export type StageColor = "default" | "accent" | "warning" | "success";

export const STAGE_COLOR: Record<Stage, StageColor> = {
  draft: "default",
  collecting: "accent",
  closed: "warning",
  drawn: "success",
};

export function stageIndex(stage: Stage): number {
  return STAGES.indexOf(stage);
}
