import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/db";
import { withLockedEvent } from "@/domain/events/lock";
import { failure, type Result } from "@/domain/events/rules";
import { queueMessage } from "@/domain/outbox";
import { displayName } from "@/domain/people/display-name";
import type { Rng } from "./chain";
import { chainMembersInOrder as membersInOrder } from "./repair-chain";
import { countUpdates, type UpdateCounts } from "./results";
import { secureRng } from "./run";

const { events, people } = schema;

/**
 * "Sortear quem começa": picks at random who opens the reveal, and keeps it unannounced so the admin can
 * draw again before anyone hears. Drawing again after an announcement takes it back the same way.
 */
export function drawStarter(eventId: string, { rng = secureRng, now = new Date() }: { rng?: Rng; now?: Date } = {}): Promise<Result> {
  return setStarter(eventId, (members) => members[rng(members.length)], now);
}

/** "Escolher quem começa": the admin names the starter, unannounced, the same as a draw. */
export function chooseStarter(eventId: string, personId: string, now = new Date()): Promise<Result> {
  return setStarter(eventId, (members) => (members.includes(personId) ? personId : null), now);
}

function setStarter(eventId: string, pick: (members: string[]) => string | null, now: Date): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "drawn") return failure("O sorteio ainda não aconteceu.");
    const members = await membersInOrder(tx, eventId);
    if (members.length === 0) return failure("Ninguém está no sorteio.");

    const picked = pick(members);
    if (!picked) return failure("Essa pessoa não está no sorteio.");
    await tx
      .update(events)
      .set({ starterPersonId: picked, starterAnnouncedAt: null, updatedAt: now })
      .where(eq(events.id, eventId));
    return { ok: true };
  });
}

/** "Avisar todos": everyone in the chain hears who starts, read when each message goes out. */
export function announceStarter(eventId: string, now = new Date()): Promise<Result> {
  return withLockedEvent(eventId, async (tx, event) => {
    if (event.stage !== "drawn") return failure("O sorteio ainda não aconteceu.");
    if (!event.starterPersonId) return failure("Sorteie quem começa antes de avisar.");
    if (event.starterAnnouncedAt) return failure("Todo mundo já foi avisado. Sorteie de novo para trocar.");

    const members = await membersInOrder(tx, eventId);
    if (!members.includes(event.starterPersonId)) return failure("Quem começa saiu do sorteio. Sorteie de novo.");

    await tx.update(events).set({ starterAnnouncedAt: now, updatedAt: now }).where(eq(events.id, eventId));
    for (const personId of members) await queueMessage(tx, { eventId, personId, kind: "starter" });
    return { ok: true };
  });
}

export interface StarterSummary {
  name: string;
  announcedAt: Date | null;
  /** How many people the announcement goes to now. */
  audience: number;
  messages: UpdateCounts;
}

/** What the panel shows. The starter isn't a pair, so their name reveals nothing (docs/adr/0004). */
export async function starterSummary(event: {
  id: string;
  starterPersonId: string | null;
  starterAnnouncedAt: Date | null;
}): Promise<StarterSummary | null> {
  if (!event.starterPersonId) return null;
  const [starter] = await db()
    .select({
      phone: people.phone,
      nameOverride: people.nameOverride,
      fullName: people.fullName,
      panelName: people.panelName,
    })
    .from(people)
    .where(eq(people.id, event.starterPersonId));
  if (!starter) return null;

  const [audience, messages] = await Promise.all([
    membersInOrder(db(), event.id),
    countUpdates(event.id, "starter"),
  ]);
  return { name: displayName(starter), announcedAt: event.starterAnnouncedAt, audience: audience.length, messages };
}

/**
 * Who the admin can pick to start: everyone in the chain, by name. Being in the chain is already on the
 * adjust page, and names alone say nothing about who drew whom (docs/adr/0004).
 */
export async function starterCandidates(eventId: string): Promise<{ id: string; name: string }[]> {
  const ids = await membersInOrder(db(), eventId);
  if (ids.length === 0) return [];
  const rows = await db()
    .select({
      id: people.id,
      phone: people.phone,
      nameOverride: people.nameOverride,
      fullName: people.fullName,
      panelName: people.panelName,
    })
    .from(people)
    .where(inArray(people.id, ids))
    .orderBy(asc(people.createdAt), asc(people.id));
  return rows.map((row) => ({ id: row.id, name: displayName(row) }));
}
