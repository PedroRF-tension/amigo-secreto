/**
 * The Event's setup rules, free of the database so the wizard can check a step before leaving it.
 * Every message is shown to the admin, so they're in pt-BR.
 */

export type Result<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

export function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

export type OptionKind = "variation" | "priceRange";

/** Flow limits: a title has 30 characters and a list 20 items. */
export const MAX_TITLE_LENGTH = 30;
export const MAX_OPTIONS: Record<OptionKind, number> = { variation: 20, priceRange: 20 };
export const MAX_NAME_LENGTH = 60;

const NOUN: Record<OptionKind, { one: string; many: string }> = {
  variation: { one: "uma variação", many: "variações" },
  priceRange: { one: "uma faixa de preço", many: "faixas de preço" },
};

/** Template parameters and Flow titles can't hold line breaks, so they never get stored. */
export function cleanText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function comparable(text: string): string {
  return cleanText(text).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function eventNameError(name: string): string | null {
  const clean = cleanText(name);
  if (!clean) return "Dê um nome ao evento.";
  return clean.length > MAX_NAME_LENGTH ? `O nome pode ter até ${MAX_NAME_LENGTH} caracteres.` : null;
}

export function organizerNameError(name: string): string | null {
  const clean = cleanText(name);
  if (!clean) return "Diga quem está organizando.";
  return clean.length > MAX_NAME_LENGTH ? `A organização pode ter até ${MAX_NAME_LENGTH} caracteres.` : null;
}

/** Checks one title against the others already in its list. */
export function optionTitleError(kind: OptionKind, label: string, others: string[]): string | null {
  const clean = cleanText(label);
  if (!clean) return "Escreva um título.";
  if (clean.length > MAX_TITLE_LENGTH) return `"${clean}" passa de ${MAX_TITLE_LENGTH} caracteres.`;
  if (others.some((other) => comparable(other) === comparable(clean))) return `"${clean}" já está na lista.`;
  return null;
}

/** Checks a whole list. Blank rows don't count: `cleanOptionList` drops them. */
export function optionListError(kind: OptionKind, labels: string[]): string | null {
  const clean = cleanOptionList(labels);
  if (clean.length === 0) return `Adicione pelo menos ${NOUN[kind].one}.`;
  const tooMany = tooManyOptionsError(kind, clean.length);
  if (tooMany) return tooMany;
  for (const [index, label] of clean.entries()) {
    const error = optionTitleError(kind, label, clean.slice(0, index));
    if (error) return error;
  }
  return null;
}

export function cleanOptionList(labels: string[]): string[] {
  return labels.map(cleanText).filter(Boolean);
}

export function tooManyOptionsError(kind: OptionKind, count: number): string | null {
  return count > MAX_OPTIONS[kind] ? `São no máximo ${MAX_OPTIONS[kind]} ${NOUN[kind].many}.` : null;
}

export function lastOptionError(kind: OptionKind): string {
  return `O evento precisa de pelo menos ${NOUN[kind].one}.`;
}

export function autoDrawError(deadlineAt: Date | null, autoDraw: boolean): string | null {
  return autoDraw && !deadlineAt ? "O sorteio automático precisa de um prazo." : null;
}

/** A past deadline would have the one-minute sweep close the Event right away. Closing is its own action. */
export function deadlineError(deadlineAt: Date | null, now: Date): string | null {
  return deadlineAt && deadlineAt <= now ? "O prazo precisa estar no futuro." : null;
}

export function scheduleError(deadlineAt: Date | null, autoDraw: boolean, now: Date): string | null {
  return autoDrawError(deadlineAt, autoDraw) ?? deadlineError(deadlineAt, now);
}

/** The first amount in a title: "R$ 1.000 a R$ 2.000" is 1000. Null when the title has no amount. */
function firstAmount(label: string): number | null {
  const match = /\d[\d.]*(?:,\d+)?/u.exec(label);
  if (!match) return null;
  return Number(match[0].replace(/\.(?=\d{3}(?:\D|$))/gu, "").replace(",", "."));
}

/**
 * "Lowest" in a tie means the first in the list, so a list out of order silently picks the wrong
 * range. Titles are free text, so this can only warn: it never blocks.
 */
export function priceRangesLookOutOfOrder(labels: string[]): boolean {
  const amounts = labels.map(firstAmount).filter((amount) => amount !== null);
  return amounts.some((amount, index) => index > 0 && amount < amounts[index - 1]);
}
