"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { parseDeadlineInput } from "@/domain/events/deadline";
import { failure, type OptionKind, type Result } from "@/domain/events/rules";
import {
  addOption,
  deleteEvent,
  moveOption,
  removeOption,
  renameOption,
  updateEventDetails,
  updateSchedule,
} from "@/domain/events/setup";
import { addPeople, type AddedPeople } from "@/domain/people/add";
import { correctPersonName, removePerson } from "@/domain/people/edit";
import { disableJoinLink, enableJoinLink } from "@/domain/people/join";
import { enqueueQueued } from "@/jobs/outbox";
import { requireAdmin } from "@/lib/admin/auth";

/** Server actions are public POST endpoints: the session and the shape get checked on every call. */
const eventId = z.uuid();
const optionKind = z.enum(["variation", "priceRange"]);
const shortText = z.string().max(500);
const UNREADABLE = "Não foi possível ler o formulário.";

async function saved<T>(id: string, command: Promise<Result<T>>): Promise<Result<T>> {
  const result = await command;
  if (result.ok) revalidatePath(`/eventos/${id}`);
  return result;
}

export async function updateDetailsAction(id: string, details: { name: string; organizerName: string }) {
  await requireAdmin();
  const parsed = z.object({ id: eventId, name: shortText, organizerName: shortText }).safeParse({ id, ...details });
  if (!parsed.success) return failure(UNREADABLE);
  const { name, organizerName } = parsed.data;
  return saved(id, updateEventDetails(id, { name, organizerName }));
}

export async function updateScheduleAction(id: string, schedule: { deadline: string; autoDraw: boolean }) {
  await requireAdmin();
  const parsed = z
    .object({ id: eventId, deadline: z.string().max(40), autoDraw: z.boolean() })
    .safeParse({ id, ...schedule });
  if (!parsed.success) return failure(UNREADABLE);

  const { deadline, autoDraw } = parsed.data;
  const deadlineAt = deadline ? parseDeadlineInput(deadline) : null;
  if (deadline && !deadlineAt) return failure("Esse prazo não é uma data válida.");
  return saved(id, updateSchedule(id, { deadlineAt, autoDraw }));
}

export async function addOptionAction(id: string, kind: OptionKind, label: string) {
  await requireAdmin();
  const parsed = z.object({ id: eventId, kind: optionKind, label: shortText }).safeParse({ id, kind, label });
  if (!parsed.success) return failure(UNREADABLE);
  return saved(id, addOption(id, kind, label));
}

export async function renameOptionAction(id: string, kind: OptionKind, optionId: string, label: string) {
  await requireAdmin();
  const parsed = z
    .object({ id: eventId, kind: optionKind, optionId: z.uuid(), label: shortText })
    .safeParse({ id, kind, optionId, label });
  if (!parsed.success) return failure(UNREADABLE);
  return saved(id, renameOption(id, kind, optionId, label));
}

export async function moveOptionAction(id: string, kind: OptionKind, optionId: string, direction: "up" | "down") {
  await requireAdmin();
  const parsed = z
    .object({ id: eventId, kind: optionKind, optionId: z.uuid(), direction: z.enum(["up", "down"]) })
    .safeParse({ id, kind, optionId, direction });
  if (!parsed.success) return failure(UNREADABLE);
  return saved(id, moveOption(id, kind, optionId, direction));
}

export async function removeOptionAction(id: string, kind: OptionKind, optionId: string) {
  await requireAdmin();
  const parsed = z.object({ id: eventId, kind: optionKind, optionId: z.uuid() }).safeParse({ id, kind, optionId });
  if (!parsed.success) return failure(UNREADABLE);
  return saved(id, removeOption(id, kind, optionId));
}

export async function deleteEventAction(id: string): Promise<{ error: string }> {
  await requireAdmin();
  if (!eventId.safeParse(id).success) return { error: UNREADABLE };
  const result = await deleteEvent(id);
  if (!result.ok) return { error: result.error };
  revalidatePath("/");
  redirect("/");
}

export async function addPeopleAction(
  id: string,
  form: { text: string; consent: boolean },
): Promise<Result<AddedPeople>> {
  await requireAdmin();
  const parsed = z
    .object({ id: eventId, text: z.string().max(50_000), consent: z.boolean() })
    .safeParse({ id, ...form });
  if (!parsed.success) return failure(UNREADABLE);
  const { text, consent } = parsed.data;
  const result = await saved(id, addPeople(id, { text, consent }));
  // People added while collecting are invited now, not at the next sweep.
  if (result.ok && result.invited > 0) await enqueueQueued();
  return result;
}

/** Turns the Join link on, or makes a new one, which retires the old. */
export async function enableJoinLinkAction(id: string): Promise<Result> {
  await requireAdmin();
  if (!eventId.safeParse(id).success) return failure(UNREADABLE);
  return saved(id, enableJoinLink(id));
}

export async function disableJoinLinkAction(id: string): Promise<Result> {
  await requireAdmin();
  if (!eventId.safeParse(id).success) return failure(UNREADABLE);
  return saved(id, disableJoinLink(id));
}

export async function correctPersonNameAction(id: string, personId: string, name: string) {
  await requireAdmin();
  const parsed = z.object({ id: eventId, personId: z.uuid(), name: shortText }).safeParse({ id, personId, name });
  if (!parsed.success) return failure(UNREADABLE);

  const result = await correctPersonName(id, personId, name);
  if (result.ok) {
    revalidatePath(`/eventos/${id}`);
    revalidatePath(`/eventos/${id}/pessoas/${personId}`);
  }
  return result;
}

export async function removePersonAction(id: string, personId: string): Promise<{ error: string }> {
  await requireAdmin();
  const parsed = z.object({ id: eventId, personId: z.uuid() }).safeParse({ id, personId });
  if (!parsed.success) return { error: UNREADABLE };

  const result = await removePerson(id, personId);
  if (!result.ok) return { error: result.error };
  revalidatePath(`/eventos/${id}`);
  redirect(`/eventos/${id}`);
}
