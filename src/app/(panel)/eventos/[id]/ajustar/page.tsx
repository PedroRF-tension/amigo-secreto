import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { adjustablePeople } from "@/domain/draw/repair-chain";
import { getEvent } from "@/domain/events/queries";
import { displayName, nameForResult } from "@/domain/people/display-name";
import { requireAdmin } from "@/lib/admin/auth";
import { PageHeader } from "../../../_components/page-header";
import { AdjustForm } from "./adjust-form";

/**
 * "Ajustar sorteio": who didn't come and who arrived late, in one step. It lists who is in the chain, which
 * is no secret (everyone there got a Result), and never who drew whom (docs/adr/0004).
 */
export default async function AdjustPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const event = await getEvent(id);
  if (!event) notFound();
  if (event.stage !== "drawn") redirect(`/eventos/${id}`);

  const people = (await adjustablePeople(id)).map((person) => ({
    id: person.id,
    name: displayName(person),
    inChain: person.inChain,
    needsName: nameForResult(person) === null,
  }));

  return (
    <div className="flex max-w-2xl flex-col gap-5">
      <PageHeader
        back={{ href: `/eventos/${id}`, label: event.name }}
        context="Só muda o alvo de quem tirou alguém que não veio. Quem entra ocupa esse lugar, e a roda continua fechada."
        title="Ajustar sorteio"
      />
      <AdjustForm
        eventId={id}
        inChain={people.filter((person) => person.inChain)}
        outside={people.filter((person) => !person.inChain)}
      />
    </div>
  );
}
