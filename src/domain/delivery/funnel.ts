import type { Delivery } from "./derive";

/** How far one person's invite has gone, furthest fact first. `out` is someone the Event no longer waits for. */
export type InviteStep = "out" | "answered" | "opened" | "read" | "delivered" | "sent" | "failed" | "queued" | "not_sent";

export function inviteStep(
  person: {
    answerStatus: "none" | "participating" | "declined";
    openedAt: Date | null;
    removedFromDrawAt?: Date | null;
    override?: "include" | "exclude" | null;
  },
  delivery: Delivery | null,
): InviteStep {
  if (person.removedFromDrawAt || person.override === "exclude") return "out";
  // A force-include beats the Answer, as it does in the Tally, so an old "not participating" row is back in.
  if (person.answerStatus === "declined") return person.override === "include" ? "answered" : "out";
  if (person.answerStatus === "participating") return "answered";
  if (person.openedAt && delivery?.state !== "failed") return "opened";
  if (!delivery || delivery.cancelled) return "not_sent";
  return delivery.state;
}

/** Each count includes everyone further along: whoever answered has plainly opened, read and received it. */
export interface InviteFunnel {
  /** Everyone the Event is waiting on or has heard from, so `out` isn't counted anywhere. */
  total: number;
  invited: number;
  delivered: number;
  read: number;
  opened: number;
  answered: number;
  failed: number;
}

const REACHED: Record<Exclude<InviteStep, "out">, number> = {
  not_sent: 0,
  queued: 0,
  failed: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  opened: 4,
  answered: 5,
};

export function inviteFunnel(people: { step: InviteStep }[]): InviteFunnel {
  const reached = people.flatMap(({ step }) => (step === "out" ? [] : [REACHED[step]]));
  const atLeast = (rank: number) => reached.filter((value) => value >= rank).length;
  return {
    total: reached.length,
    invited: atLeast(1),
    delivered: atLeast(2),
    read: atLeast(3),
    opened: atLeast(4),
    answered: atLeast(5),
    failed: people.filter(({ step }) => step === "failed").length,
  };
}
