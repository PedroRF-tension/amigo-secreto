"use server";

import { redirect } from "next/navigation";
import { unlockAdmin } from "@/lib/admin/auth";

export interface UnlockState {
  error?: string;
}

export async function unlock(_previous: UnlockState, form: FormData): Promise<UnlockState> {
  const result = await unlockAdmin(String(form.get("key") ?? ""));
  if (result.error) return result;
  redirect("/");
}
