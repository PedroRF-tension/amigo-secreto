import { Gift, Plus } from "@gravity-ui/icons";
import { Card } from "@heroui/react";
import { EmptyState } from "@heroui-pro/react";
import { buttonVariants } from "@heroui/styles";
import Link from "next/link";
import { listEventProgress, type EventProgress } from "@/domain/delivery/queries";
import { listEvents, type EventListItem } from "@/domain/events/queries";
import type { Stage } from "@/domain/stage";
import { requireAdmin } from "@/lib/admin/auth";
import { formatDeadline, pluralize } from "@/lib/format";
import { PageHeader } from "../_components/page-header";
import { StageChip } from "../_components/stage-chip";
import { StageMeter } from "../eventos/[id]/_stage/stage-card";

const NEW_EVENT_PATH = "/eventos/novo";

/** Within a group, whatever is waiting on the admin comes first: a review before answers before a draft. */
const GROUPS: { title: string; stages: Stage[] }[] = [
  { title: "Em andamento", stages: ["closed", "collecting", "draft"] },
  { title: "Concluídos", stages: ["drawn"] },
];

/** What's going on in the Event, in its own terms. */
function statusLine({ stage, peopleCount, deadlineAt }: EventListItem, progress: EventProgress | undefined): string {
  switch (stage) {
    case "draft":
      return peopleCount === 0 ? "Ninguém adicionado ainda" : `${pluralize(peopleCount, "pessoa", "pessoas")}, convite não enviado`;
    case "collecting": {
      // Non-breaking, so a narrow card wraps before the deadline and not between its date and time.
      const deadline = deadlineAt ? ` · prazo ${formatDeadline(deadlineAt).replaceAll(" ", " ")}` : "";
      if (!progress?.total) return `Ninguém para responder${deadline}`;
      return `${progress.answered} de ${progress.total} ${progress.answered === 1 ? "respondeu" : "responderam"}${deadline}`;
    }
    case "closed":
      return "Esperando sua revisão";
    case "drawn":
      return "Sorteio feito";
  }
}

function EventCard({ event, progress }: { event: EventListItem; progress: EventProgress | undefined }) {
  return (
    <li className="min-w-0">
      <Link
        className="focus-visible:outline-focus block h-full rounded-3xl no-underline focus-visible:outline-2 focus-visible:outline-offset-2"
        href={`/eventos/${event.id}`}
      >
        <Card className="hover:bg-surface-secondary h-full gap-1.5 p-4">
          {/* The chip drops below a name that needs the room, instead of squeezing it into a sliver. */}
          <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
            <Card.Title className="font-display min-w-0 flex-[1_1_60%] text-lg leading-snug font-semibold break-words">
              {event.name}
            </Card.Title>
            <span className="shrink-0">
              <StageChip stage={event.stage} />
            </span>
          </div>
          <Card.Description className="tabular-nums">{statusLine(event, progress)}</Card.Description>
          {event.stage === "collecting" && Boolean(progress?.total) && (
            // The line above says the same in words, so this stays out of the link's name.
            <div aria-hidden className="mt-1.5">
              <StageMeter label="Respostas" total={progress?.total ?? 0} value={progress?.answered ?? 0} />
            </div>
          )}
        </Card>
      </Link>
    </li>
  );
}

export default async function EventsPage() {
  await requireAdmin();
  const [events, progress] = await Promise.all([listEvents(), listEventProgress()]);

  const groups = GROUPS.flatMap(({ title, stages }) => {
    const members = stages.flatMap((stage) => events.filter((event) => event.stage === stage));
    return members.length > 0 ? [{ title, members }] : [];
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        action={
          events.length > 0 && (
            <Link className={`${buttonVariants()} no-underline`} href={NEW_EVENT_PATH}>
              <Plus />
              Novo evento
            </Link>
          )
        }
        title="Eventos"
      />

      {events.length === 0 ? (
        <EmptyState>
          <EmptyState.Header>
            <EmptyState.Media variant="icon">
              <Gift />
            </EmptyState.Media>
            <EmptyState.Title>Nenhum evento ainda</EmptyState.Title>
            <EmptyState.Description>Crie o primeiro amigo secreto para começar.</EmptyState.Description>
          </EmptyState.Header>
          <EmptyState.Content>
            <Link className={`${buttonVariants()} no-underline`} href={NEW_EVENT_PATH}>
              Novo evento
            </Link>
          </EmptyState.Content>
        </EmptyState>
      ) : (
        groups.map(({ title, members }) => (
          <section aria-label={title} className="flex flex-col gap-2" key={title}>
            {groups.length > 1 && (
              <h2 className="text-muted px-1 text-xs font-medium">
                {title}
                <span className="ml-1 tabular-nums">{members.length}</span>
              </h2>
            )}
            <ul className="grid gap-3 sm:grid-cols-2">
              {members.map((event) => (
                <EventCard event={event} key={event.id} progress={progress.get(event.id)} />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
