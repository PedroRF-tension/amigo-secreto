import type { EventRow } from "@/domain/events/queries";
import { headsUpMessage } from "@/domain/people/heads-up";
import { whatsappJoinUrl } from "@/domain/people/join-code";
import { whatsappDisplayNumber } from "@/whatsapp/config";
import { AddPeopleForm } from "../_components/add-people-form";

/** The button that opens the form. "primary" is the stage's main action; "quiet" sits in the people list's header. */
export function AddPeople({ event, emphasis }: { event: EventRow; emphasis: "primary" | "quiet" }) {
  if (event.stage === "closed" || event.stage === "drawn") return null;

  const number = whatsappDisplayNumber();
  const joinUrl = event.joinCode && number ? whatsappJoinUrl(number, event.name, event.joinCode) : null;
  return (
    <AddPeopleForm
      collecting={event.stage === "collecting"}
      emphasis={emphasis}
      eventId={event.id}
      headsUp={headsUpMessage(event, number, joinUrl)}
      headsUpHasNumber={number !== null}
    />
  );
}
