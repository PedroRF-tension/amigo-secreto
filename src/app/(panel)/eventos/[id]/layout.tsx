import { notFound } from "next/navigation";
import { z } from "zod";
import { getEvent } from "@/domain/events/queries";
import { requireAdmin } from "@/lib/admin/auth";

/** Outside loading.tsx, whose skeleton starts the response: a missing Event here is still a real 404. */
export default async function EventLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success || !(await getEvent(id))) notFound();
  return children;
}
