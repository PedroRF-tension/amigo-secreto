import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type DbOrTx } from "@/db";
import { displayName, formatPhone } from "@/domain/people/display-name";
import type { Stage } from "@/domain/stage";
import { deriveDelivery, personStatus, type PersonStatus, type StatusEvent } from "./derive";
import { inviteStep, type InviteStep } from "./funnel";

const { messageStatuses, outboxMessages, people } = schema;

/** Someone the admin took out by hand, whatever they answered. Their votes stay stored, so this can be undone. */
const EXCLUDED: PersonStatus = { label: "Excluída", color: "default", detail: null };

/** Old rows can still say the person didn't want in. Nobody can say that any more, and nobody's waiting on them. */
const NOT_PARTICIPATING: PersonStatus = { label: "Não participa", color: "default", detail: null };

/** Someone whose old answer was not to participate, brought back by the admin. */
const INCLUDED: PersonStatus = { label: "Incluída", color: "success", detail: null };

export interface PersonWithStatus {
  id: string;
  name: string;
  /** Formatted, and null when the name already is the phone. */
  phone: string | null;
  status: PersonStatus;
  /** How far the invite got, for grouping people and counting the funnel. */
  step: InviteStep;
  /** Whether a reminder or resend would go to this person now. */
  canResend: boolean;
}

/** The statuses of these messages' current wamids, grouped by wamid: a retry starts again from its own. */
export async function loadStatuses(
  conn: DbOrTx,
  messages: { wamid: string | null }[],
): Promise<Map<string, StatusEvent[]>> {
  const wamids = messages.flatMap((message) => (message.wamid ? [message.wamid] : []));
  const statuses = wamids.length
    ? await conn
        .select({ wamid: messageStatuses.wamid, status: messageStatuses.status, errorCode: messageStatuses.errorCode })
        .from(messageStatuses)
        .where(inArray(messageStatuses.wamid, wamids))
    : [];
  const byWamid = new Map<string, StatusEvent[]>();
  for (const { wamid, ...event } of statuses) byWamid.set(wamid, [...(byWamid.get(wamid) ?? []), event]);
  return byWamid;
}

/** The admin's decision beats the person's Answer here as it does in the Tally. A repair beats both. */
function listStatus(
  person: Parameters<typeof personStatus>[0] & { override: "include" | "exclude" | null },
  delivery: Parameters<typeof personStatus>[1],
): PersonStatus {
  if (person.removedFromDrawAt) return personStatus(person, delivery);
  if (person.override === "exclude") return EXCLUDED;
  if (person.answerStatus === "declined") return person.override === "include" ? INCLUDED : NOT_PARTICIPATING;
  return personStatus(person, delivery);
}

/**
 * The people list. Selects only what it shows, so Flow tokens and observations can't reach page data.
 * Reads invites only: per-person statuses of other kinds could reveal the draw (docs/adr/0004).
 */
export async function listPeopleWithStatus(event: { id: string; stage: Stage }): Promise<PersonWithStatus[]> {
  const [rows, invites] = await Promise.all([
    db()
      .select({
        id: people.id,
        phone: people.phone,
        nameOverride: people.nameOverride,
        fullName: people.fullName,
        panelName: people.panelName,
        answerStatus: people.answerStatus,
        openedAt: people.openedAt,
        override: people.override,
        removedFromDrawAt: people.removedFromDrawAt,
      })
      .from(people)
      .where(eq(people.eventId, event.id))
      .orderBy(asc(people.createdAt)),
    db()
      .select({
        personId: outboxMessages.personId,
        state: outboxMessages.state,
        wamid: outboxMessages.wamid,
        errorCode: outboxMessages.errorCode,
        errorDetail: outboxMessages.errorDetail,
      })
      .from(outboxMessages)
      .where(and(eq(outboxMessages.eventId, event.id), eq(outboxMessages.kind, "invite")))
      .orderBy(desc(outboxMessages.createdAt)),
  ]);

  const latestInvite = new Map<string, (typeof invites)[number]>();
  for (const invite of invites) if (!latestInvite.has(invite.personId)) latestInvite.set(invite.personId, invite);

  const statusesByWamid = await loadStatuses(db(), [...latestInvite.values()]);

  return rows.map((person) => {
    const invite = latestInvite.get(person.id);
    const delivery = invite ? deriveDelivery(invite, (invite.wamid && statusesByWamid.get(invite.wamid)) || []) : null;
    const name = displayName(person);
    const phone = formatPhone(person.phone);
    return {
      id: person.id,
      name,
      phone: name === phone ? null : phone,
      status: listStatus(person, delivery),
      step: inviteStep(person, delivery),
      canResend:
        event.stage === "collecting" &&
        person.answerStatus === "none" &&
        person.override !== "exclude" &&
        delivery?.state !== "queued",
    };
  });
}

export interface EventProgress {
  /** Everyone the Event is waiting on or has heard from, by the same rule as `inviteStep`'s "out". */
  total: number;
  answered: number;
}

/** Answer counts for the Events list, by Event. Reads people only, never who drew whom. */
export async function listEventProgress(): Promise<Map<string, EventProgress>> {
  const rows = await db()
    .select({
      eventId: people.eventId,
      total: sql<number>`count(*)::int`,
      answered: sql<number>`(count(*) filter (where ${people.answerStatus} <> 'none'))::int`,
    })
    .from(people)
    .where(
      sql`${people.removedFromDrawAt} is null and ${people.override} is distinct from 'exclude' and (${people.answerStatus} <> 'declined' or ${people.override} = 'include')`,
    )
    .groupBy(people.eventId);
  return new Map(rows.map(({ eventId, total, answered }) => [eventId, { total, answered }]));
}
