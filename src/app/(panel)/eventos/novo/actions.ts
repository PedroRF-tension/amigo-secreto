"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseDeadlineInput } from "@/domain/events/deadline";
import { createEvent } from "@/domain/events/setup";
import { requireAdmin } from "@/lib/admin/auth";

/** Only the shape: the rules, and their messages, live in the domain command. */
const eventForm = z.object({
  name: z.string().max(500),
  organizerName: z.string().max(500),
  variations: z.array(z.string().max(500)).max(100),
  priceRanges: z.array(z.string().max(500)).max(100),
  deadline: z.string().max(40),
  autoDraw: z.boolean(),
});

export async function createEventAction(form: z.input<typeof eventForm>): Promise<{ error: string }> {
  await requireAdmin();
  const parsed = eventForm.safeParse(form);
  if (!parsed.success) return { error: "Não foi possível ler o formulário." };

  const { deadline, ...input } = parsed.data;
  const deadlineAt = deadline ? parseDeadlineInput(deadline) : null;
  if (deadline && !deadlineAt) return { error: "Esse prazo não é uma data válida." };

  const result = await createEvent({ ...input, deadlineAt });
  if (!result.ok) return { error: result.error };

  revalidatePath("/");
  redirect(`/eventos/${result.eventId}`);
}
