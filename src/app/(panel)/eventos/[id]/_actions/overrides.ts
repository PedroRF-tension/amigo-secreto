"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  setPersonOverride,
  setWinnerOverride,
  type PersonOverrideResult,
  type WinnerKind,
  type WinnerOverrideResult,
} from "@/domain/overrides";
import { requireAdmin } from "@/lib/admin/auth";

type OverrideRefusal = Extract<PersonOverrideResult | WinnerOverrideResult, { ok: false }>["code"];

export interface OverrideActionResult {
  error?: string;
  /** Lets the panel tell `name_required`, which it answers by asking for a name, from the other refusals. */
  code?: OverrideRefusal;
}

const ERRORS: Record<OverrideRefusal, string> = {
  not_found: "Não encontramos essa opção neste evento.",
  wrong_stage: "Depois do sorteio, a apuração não muda mais.",
  name_required: "Digite o nome da pessoa.",
};

const personSchema = z.object({
  eventId: z.uuid(),
  personId: z.uuid(),
  override: z.enum(["include", "exclude"]).nullable(),
  name: z.string().max(100).optional(),
});

const winnerSchema = z.object({
  eventId: z.uuid(),
  kind: z.enum(["variation", "priceRange"]),
  optionId: z.uuid().nullable(),
});

export async function overridePerson(input: {
  eventId: string;
  personId: string;
  override: "include" | "exclude" | null;
  name?: string;
}): Promise<OverrideActionResult> {
  await requireAdmin();
  const parsed = personSchema.safeParse(input);
  if (!parsed.success) return { error: ERRORS.not_found };

  const { eventId, personId, override, name } = parsed.data;
  const result = await setPersonOverride(eventId, personId, override, { name });
  revalidatePath(`/eventos/${eventId}`);
  return result.ok ? {} : { error: ERRORS[result.code], code: result.code };
}

export async function overrideWinner(input: {
  eventId: string;
  kind: WinnerKind;
  optionId: string | null;
}): Promise<OverrideActionResult> {
  await requireAdmin();
  const parsed = winnerSchema.safeParse(input);
  if (!parsed.success) return { error: ERRORS.not_found };

  const { eventId, kind, optionId } = parsed.data;
  const result = await setWinnerOverride(eventId, kind, optionId);
  revalidatePath(`/eventos/${eventId}`);
  return result.ok ? {} : { error: ERRORS[result.code] };
}
