"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { closeEvent, reopenEvent, type CloseResult, type ReopenResult } from "@/domain/close";
import { requireAdmin } from "@/lib/admin/auth";

export interface StageActionResult {
  error?: string;
}

const CLOSE_ERRORS: Record<Extract<CloseResult, { ok: false }>["code"], string> = {
  not_found: "Evento não encontrado.",
  not_collecting: "O formulário não está aberto.",
};

const REOPEN_ERRORS: Record<Extract<ReopenResult, { ok: false }>["code"], string> = {
  not_found: "Evento não encontrado.",
  not_closed: "Só dá para reabrir um formulário fechado, antes do sorteio.",
  deadline_not_future: "Escolha um prazo no futuro ou deixe em branco.",
};

const eventIdSchema = z.uuid();
const deadlineSchema = z.iso.datetime().nullable();

export async function closeForm(eventId: string): Promise<StageActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: CLOSE_ERRORS.not_found };

  const result = await closeEvent(id.data);
  // Also when refused: a sweep may have closed it first, and the page should show that.
  revalidatePath(`/eventos/${id.data}`);
  return result.ok ? {} : { error: CLOSE_ERRORS[result.code] };
}

export async function reopenForm(eventId: string, deadlineAt: string | null): Promise<StageActionResult> {
  await requireAdmin();
  const id = eventIdSchema.safeParse(eventId);
  if (!id.success) return { error: REOPEN_ERRORS.not_found };
  const deadline = deadlineSchema.safeParse(deadlineAt);
  if (!deadline.success) return { error: REOPEN_ERRORS.deadline_not_future };

  const result = await reopenEvent(id.data, { deadlineAt: deadline.data ? new Date(deadline.data) : null });
  revalidatePath(`/eventos/${id.data}`);
  return result.ok ? {} : { error: REOPEN_ERRORS[result.code] };
}
