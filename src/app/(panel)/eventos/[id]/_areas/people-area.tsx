import { Persons } from "@gravity-ui/icons";
import { EmptyState } from "@heroui-pro/react";
import { listPeopleWithStatus } from "@/domain/delivery/queries";
import type { EventRow } from "@/domain/events/queries";
import { MIN_PEOPLE_TO_SEND } from "@/domain/invites";
import { whatsappConfig } from "@/whatsapp/config";
import { PeopleList } from "../_components/people-list";
import { RefreshPoller } from "../_components/refresh-poller";
import { AddPeople } from "./add-people";
import { JoinLink } from "./join-link";

export async function PeopleArea({ event }: { event: EventRow }) {
  const allPeople = await listPeopleWithStatus(event);
  // While a draft has too few people, adding them is the stage's own primary action, up in the stage card.
  const addHere = event.stage === "collecting" || (event.stage === "draft" && allPeople.length >= MIN_PEOPLE_TO_SEND);
  const add = addHere ? <AddPeople emphasis="quiet" event={event} /> : null;

  if (allPeople.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        {add && <div className="flex justify-end">{add}</div>}
        <JoinLink event={event} />
        <EmptyState>
          <EmptyState.Header>
            <EmptyState.Media variant="icon">
              <Persons />
            </EmptyState.Media>
            <EmptyState.Title>Ninguém por aqui ainda</EmptyState.Title>
            <EmptyState.Description>As pessoas adicionadas aparecem nesta lista.</EmptyState.Description>
          </EmptyState.Header>
        </EmptyState>
      </div>
    );
  }

  // Without WhatsApp nothing can be resent, so the list offers no selection either.
  const people = whatsappConfig() ? allPeople : allPeople.map((person) => ({ ...person, canResend: false }));

  return (
    <div className="flex flex-col gap-4">
      <RefreshPoller />
      <JoinLink event={event} />
      <PeopleList addAction={add} eventId={event.id} people={people} stage={event.stage} />
      {event.stage === "closed" && (
        <p className="text-muted text-sm">O formulário está fechado. Reabra o evento para adicionar pessoas.</p>
      )}
    </div>
  );
}
