/**
 * The Draw's chain, free of the database. Whatever comes out of here is who drew whom, so it stays on the
 * server and never gets logged (docs/adr/0004).
 */
import { extraLatecomers, MIN_PEOPLE_IN_CHAIN } from "./counts";

export interface Assignment {
  giverId: string;
  receiverId: string;
}

/** A random whole number from 0 up to, but not including, `below`. */
export type Rng = (below: number) => number;

export { MIN_PEOPLE_IN_CHAIN };

/** Fisher-Yates, taking all its randomness from `rng`. */
function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const copy = [...items];
  for (let last = copy.length - 1; last > 0; last -= 1) {
    const picked = rng(last + 1);
    [copy[last], copy[picked]] = [copy[picked], copy[last]];
  }
  return copy;
}

/**
 * Shuffles everyone into one circle, each person drawing the next. A single circle has no self-draws and
 * no separate subgroups, and from 3 people up it can't hold a mutual pair either.
 */
export function draw(members: readonly string[], rng: Rng): Assignment[] {
  if (members.length < MIN_PEOPLE_IN_CHAIN) throw new Error("A draw needs at least 2 people");
  if (new Set(members).size !== members.length) throw new Error("A draw can't have the same person twice");

  const circle = shuffled(members, rng);
  return circle.map((giverId, index) => ({ giverId, receiverId: circle[(index + 1) % circle.length] }));
}

export type ReshapeRefusal =
  | "nothing_to_do"
  | "too_few_people"
  | "not_in_chain"
  | "already_in_chain"
  | "needs_volunteer"
  | "volunteer_not_in_chain";

export type Reshape =
  | {
      ok: true;
      chain: Assignment[];
      /** Givers who stay and whose target changed: each one needs an Update. */
      changedGivers: string[];
      /**
       * How many Updates to record. It depends only on what the admin chose, never on where people sat in
       * the chain, so the panel's count can't tell whether two absent people drew each other
       * (docs/adr/0006). It's never less than `changedGivers.length`.
       */
      updateCount: number;
    }
  | { ok: false; reason: ReshapeRefusal };

/** The chain as one walk round the circle, starting anywhere. */
function circleOf(chain: readonly Assignment[]): string[] {
  const receiverOf = new Map(chain.map((pair) => [pair.giverId, pair.receiverId]));
  const circle = [chain[0].giverId];
  for (let next = receiverOf.get(circle[0]); next !== undefined && next !== circle[0]; next = receiverOf.get(next)) {
    circle.push(next);
    if (circle.length > chain.length) break;
  }
  if (circle.length !== chain.length) throw new Error("The chain isn't a single loop");
  return circle;
}

/**
 * Takes absent people out of a drawn chain and brings latecomers in, keeping one closed loop. Whoever drew
 * someone present keeps them: each run of absent people leaves a gap after its giver, and latecomers fill
 * those gaps, as many as there are absent people, a gap taking more than one when absent people sat
 * together. Latecomers beyond that go after volunteers the admin picked, who are the only present people
 * to get a new target. A gap nobody fills closes, its giver taking the next person still there.
 */
export function reshape(
  chain: readonly Assignment[],
  { absent, joining, volunteers = [] }: { absent: readonly string[]; joining: readonly string[]; volunteers?: readonly string[] },
  rng: Rng,
): Reshape {
  const leaving = new Set(absent);
  const arriving = [...new Set(joining)];
  const hosts = [...new Set(volunteers)];
  if (leaving.size === 0 && arriving.length === 0) return { ok: false, reason: "nothing_to_do" };

  const givers = new Set(chain.map((pair) => pair.giverId));
  if ([...leaving].some((id) => !givers.has(id))) return { ok: false, reason: "not_in_chain" };
  if (arriving.some((id) => givers.has(id))) return { ok: false, reason: "already_in_chain" };
  const staying = chain.length - leaving.size;
  if (staying + arriving.length < MIN_PEOPLE_IN_CHAIN) return { ok: false, reason: "too_few_people" };

  const extras = extraLatecomers(leaving.size, arriving.length, staying);
  if (extras > 0 && hosts.length === 0) return { ok: false, reason: "needs_volunteer" };
  if (extras > 0 && hosts.some((id) => !givers.has(id) || leaving.has(id))) {
    return { ok: false, reason: "volunteer_not_in_chain" };
  }

  if (staying === 0) return { ok: true, chain: draw(arriving, rng), changedGivers: [], updateCount: 0 };

  const present = circleOf(chain).filter((id) => !leaving.has(id));
  const receiverBefore = new Map(chain.map((pair) => [pair.giverId, pair.receiverId]));
  const gaps = present.filter((id) => leaving.has(receiverBefore.get(id) as string));

  // Who each latecomer goes after: a gap for as many as there are absent people, every gap at least once,
  // then the volunteers, taking turns.
  const after = new Map<string, string[]>();
  const place = (giver: string, latecomer: string) => after.set(giver, [...(after.get(giver) ?? []), latecomer]);
  const shuffledGaps = shuffled(gaps, rng);
  const shuffledHosts = shuffled(hosts, rng);
  shuffled(arriving, rng).forEach((latecomer, order) => {
    if (order < leaving.size) {
      place(order < shuffledGaps.length ? shuffledGaps[order] : shuffledGaps[rng(shuffledGaps.length)], latecomer);
    } else {
      place(shuffledHosts[(order - leaving.size) % shuffledHosts.length], latecomer);
    }
  });

  const reshaped = present.flatMap((id) => [id, ...(after.get(id) ?? [])]);
  const next = reshaped.map((giverId, index) => ({ giverId, receiverId: reshaped[(index + 1) % reshaped.length] }));
  const changedGivers = next
    .filter((pair) => receiverBefore.has(pair.giverId) && receiverBefore.get(pair.giverId) !== pair.receiverId)
    .map((pair) => pair.giverId);

  return { ok: true, chain: next, changedGivers, updateCount: leaving.size + Math.min(extras, hosts.length) };
}
