import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db, schema } from "@/db";
import { requireAdmin } from "@/lib/admin/auth";

const { people } = schema;

/** Outside loading.tsx, whose skeleton starts the response: someone from another Event is still a real 404. */
export default async function PersonLayout({
  params,
  children,
}: {
  params: Promise<{ id: string; personId: string }>;
  children: React.ReactNode;
}) {
  await requireAdmin();
  const { id, personId } = await params;
  if (!z.uuid().safeParse(personId).success) notFound();
  const [person] = await db()
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.id, personId), eq(people.eventId, id)))
    .limit(1);
  if (!person) notFound();
  return children;
}
