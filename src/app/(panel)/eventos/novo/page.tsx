import { requireAdmin } from "@/lib/admin/auth";
import { PageHeader } from "../../_components/page-header";
import { EventWizard } from "./event-wizard";

export default async function NewEventPage() {
  await requireAdmin();
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-5">
      <PageHeader back={{ href: "/", label: "Eventos" }} title="Novo evento" />
      <EventWizard />
    </div>
  );
}
