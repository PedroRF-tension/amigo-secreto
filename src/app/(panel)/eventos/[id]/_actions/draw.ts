"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { DRAW_BLOCKER_TEXT } from "@/domain/draw/decision";
import { adjustDraw, repairChain } from "@/domain/draw/repair-chain";
import { resendFailedUpdates, resendResult } from "@/domain/draw/results";
import { drawEvent, type DrawRefusal } from "@/domain/draw/run";
import { announceStarter, chooseStarter, drawStarter } from "@/domain/draw/starter";
import { enqueueQueued } from "@/jobs/outbox";
import { requireAdmin } from "@/lib/admin/auth";

/** Everything these actions answer reaches the browser, so they only ever say what went wrong (docs/adr/0004). */
export interface DrawActionResult {
  error?: string;
}

const DRAW_ERRORS: Record<DrawRefusal, string> = {
  ...DRAW_BLOCKER_TEXT,
  not_found: "Evento não encontrado.",
  wrong_stage: "Só dá para sortear um evento com o formulário fechado, e uma vez só.",
  whatsapp_not_configured: "WhatsApp não configurado.",
};

const UNREADABLE = "Não encontramos esse evento ou essa pessoa.";
const eventIdSchema = z.uuid();
const personSchema = z.object({ eventId: z.uuid(), personId: z.uuid() });

export async function drawAction(eventId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: UNREADABLE };

  const result = await drawEvent(id.data);
  // Also when refused: the sweep may have drawn it first, and the page should show that.
  revalidatePath(`/eventos/${id.data}`);
  if (!result.ok) return { error: DRAW_ERRORS[result.code] };
  await enqueueQueued();
  return {};
}

export async function repairPersonAction(eventId: string, personId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const parsed = personSchema.safeParse({ eventId, personId });
  if (!parsed.success) return { error: UNREADABLE };

  const result = await repairChain(parsed.data.eventId, parsed.data.personId);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  revalidatePath(`/eventos/${parsed.data.eventId}`);
  redirect(`/eventos/${parsed.data.eventId}`);
}

export async function resendResultAction(eventId: string, personId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const parsed = personSchema.safeParse({ eventId, personId });
  if (!parsed.success) return { error: UNREADABLE };

  const result = await resendResult(parsed.data.eventId, parsed.data.personId);
  revalidatePath(`/eventos/${parsed.data.eventId}`);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  return {};
}

export async function resendFailedUpdatesAction(eventId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: UNREADABLE };

  const result = await resendFailedUpdates(id.data);
  revalidatePath(`/eventos/${id.data}`);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  return {};
}

const adjustmentSchema = z.object({
  absentIds: z.array(z.uuid()).max(500),
  joiningIds: z.array(z.uuid()).max(500),
  volunteerIds: z.array(z.uuid()).max(500),
  names: z.record(z.uuid(), z.string().max(200)),
  newPeople: z.string().max(20_000),
  consent: z.boolean(),
});

export type AdjustmentInput = z.input<typeof adjustmentSchema>;

/** "Ajustar sorteio": absent people out, latecomers in, in one step. Answers only with what went wrong. */
export async function adjustDrawAction(eventId: string, input: AdjustmentInput): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  const adjustment = adjustmentSchema.safeParse(input);
  if (!id.success || !adjustment.success) return { error: UNREADABLE };

  const result = await adjustDraw(id.data, adjustment.data);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  revalidatePath(`/eventos/${id.data}`);
  redirect(`/eventos/${id.data}`);
}

export async function drawStarterAction(eventId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: UNREADABLE };

  const result = await drawStarter(id.data);
  revalidatePath(`/eventos/${id.data}`);
  return result.ok ? {} : { error: result.error };
}

export async function chooseStarterAction(eventId: string, personId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const ids = personSchema.safeParse({ eventId, personId });
  if (!ids.success) return { error: UNREADABLE };

  const result = await chooseStarter(ids.data.eventId, ids.data.personId);
  revalidatePath(`/eventos/${ids.data.eventId}`);
  return result.ok ? {} : { error: result.error };
}

export async function announceStarterAction(eventId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: UNREADABLE };

  const result = await announceStarter(id.data);
  revalidatePath(`/eventos/${id.data}`);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  return {};
}

export async function resendFailedStartersAction(eventId: string): Promise<DrawActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: UNREADABLE };

  const result = await resendFailedUpdates(id.data, "starter");
  revalidatePath(`/eventos/${id.data}`);
  if (!result.ok) return { error: result.error };
  await enqueueQueued();
  return {};
}
