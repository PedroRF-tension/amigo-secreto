"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { enqueueOutbox } from "@/jobs/outbox";
import { lockAdmin, requireAdmin } from "@/lib/admin/auth";
import { resumeMessaging } from "@/whatsapp/pause";

export async function lock(): Promise<void> {
  await lockAdmin();
  redirect("/entrar");
}

/** Clears a global pause. If the problem is still there, the next send pauses again. */
export async function resumeSends(): Promise<void> {
  await requireAdmin();
  await enqueueOutbox(await resumeMessaging());
  revalidatePath("/", "layout");
}
