import { notFound } from "next/navigation";
import { z } from "zod";
import { getEvent } from "@/domain/events/queries";
import { requireAdmin } from "@/lib/admin/auth";
import { PageHeader } from "../../../_components/page-header";
import { EventTabs } from "../_components/event-tabs";
import { PeopleArea } from "../_areas/people-area";
import { ResultsArea } from "../_areas/results-area";
import { SettingsArea } from "../_areas/settings-area";
import { VotesArea } from "../_areas/votes-area";
import { StagePanel } from "../_stage/stage-panel";

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const event = await getEvent(id);
  if (!event) notFound();

  return (
    // On a desktop the stage stays in view beside the long lists. On a phone it's simply first.
    <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,23rem)_minmax(0,1fr)] lg:items-start lg:gap-10">
      <div className="flex flex-col gap-5 lg:sticky lg:top-20">
        <PageHeader back={{ href: "/", label: "Eventos" }} title={event.name} />
        <StagePanel event={event} />
      </div>
      <EventTabs
        areas={{
          pessoas: <PeopleArea event={event} />,
          // Tabs a stage doesn't show aren't rendered at all, so their data never reaches the page.
          votos: event.stage === "draft" ? null : <VotesArea event={event} />,
          resultado: event.stage === "drawn" ? <ResultsArea event={event} /> : null,
          ajustes: <SettingsArea event={event} />,
        }}
        key={event.stage}
        stage={event.stage}
      />
    </div>
  );
}
