"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { remindPending, resendInvites, sendForm, type InviteRefusal, type InviteResult } from "@/domain/invites";
import { enqueueOutbox } from "@/jobs/outbox";
import { requireAdmin } from "@/lib/admin/auth";

export interface InviteActionResult {
  error?: string;
}

const REFUSAL: Record<InviteRefusal, string> = {
  not_found: "Evento não encontrado.",
  wrong_stage: "O evento não está mais nesta etapa.",
  too_few_people: "Adicione pelo menos 2 pessoas antes de enviar.",
  deadline_passed: "O prazo já passou. Escolha um novo prazo antes de enviar.",
  whatsapp_not_configured: "WhatsApp não configurado.",
};

const eventIdSchema = z.uuid();
const personIdsSchema = z.array(z.uuid()).min(1).max(500);

async function finish(eventId: string, result: InviteResult): Promise<InviteActionResult> {
  if (!result.ok) return { error: REFUSAL[result.reason] };
  await enqueueOutbox(result.outboxIds);
  revalidatePath(`/eventos/${eventId}`);
  return {};
}

export async function sendFormAction(eventId: string): Promise<InviteActionResult> {
  await requireAdmin();
  const id = eventIdSchema.parse(eventId);
  return finish(id, await sendForm(id));
}

export async function remindPendingAction(eventId: string): Promise<InviteActionResult> {
  await requireAdmin();
  const id = eventIdSchema.parse(eventId);
  return finish(id, await remindPending(id));
}

/** Also what a person's own page should call for its resend button, with one ID. */
export async function resendInvitesAction(eventId: string, personIds: string[]): Promise<InviteActionResult> {
  await requireAdmin();
  const id = eventIdSchema.parse(eventId);
  return finish(id, await resendInvites(id, personIdsSchema.parse(personIds)));
}
