import { randomInt } from "node:crypto";
import { describe, expect, it } from "vitest";
import { draw, reshape, type Assignment, type Reshape } from "./chain";

const secureRng = (below: number) => randomInt(below);

function people(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `person-${index}`);
}

/** Walks the loop from one person. Everyone is reached exactly when there are no separate subgroups. */
function loopFrom(chain: Assignment[], start: string): string[] {
  const receiverOf = new Map(chain.map((pair) => [pair.giverId, pair.receiverId]));
  const walked = [start];
  for (let next = receiverOf.get(start); next !== undefined && next !== start; next = receiverOf.get(next)) {
    walked.push(next);
    if (walked.length > chain.length) throw new Error("Walked past the chain's length");
  }
  return walked;
}

function expectSingleLoop(chain: Assignment[], members: string[]) {
  expect(chain.map((pair) => pair.giverId).sort()).toEqual([...members].sort());
  expect(chain.map((pair) => pair.receiverId).sort()).toEqual([...members].sort());
  expect(loopFrom(chain, members[0]).sort()).toEqual([...members].sort());
}

describe("draw", () => {
  it.each([2, 3, 4, 5, 8, 21])("builds a single closed loop through %i people", (count) => {
    const members = people(count);
    for (let round = 0; round < 200; round += 1) expectSingleLoop(draw(members, secureRng), members);
  });

  it("never has anyone draw themselves", () => {
    for (const count of [2, 3, 4, 7]) {
      for (let round = 0; round < 200; round += 1) {
        expect(draw(people(count), secureRng).every((pair) => pair.giverId !== pair.receiverId)).toBe(true);
      }
    }
  });

  it("has no mutual pairs from 3 people up", () => {
    for (const count of [3, 4, 5, 9]) {
      for (let round = 0; round < 200; round += 1) {
        const chain = draw(people(count), secureRng);
        const mutual = chain.filter((pair) =>
          chain.some((other) => other.giverId === pair.receiverId && other.receiverId === pair.giverId),
        );
        expect(mutual).toEqual([]);
      }
    }
  });

  it("with exactly 2 people, they draw each other", () => {
    expect(draw(["ana", "bruno"], secureRng)).toEqual(
      expect.arrayContaining([
        { giverId: "ana", receiverId: "bruno" },
        { giverId: "bruno", receiverId: "ana" },
      ]),
    );
  });

  it("takes all its randomness from the rng it was given", () => {
    const script = () => {
      const picks = [1, 0, 2, 1, 0];
      return (below: number) => (picks.shift() ?? 0) % below;
    };
    const members = people(6);

    expect(draw(members, script())).toEqual(draw(members, script()));
    expect(draw(members, script())).not.toEqual(draw(members, () => 0));
  });

  it("reaches every possible loop about equally often", () => {
    // 4 people have 3! = 6 loops. Over 6,000 draws each expects 1,000, with a standard deviation near 29.
    const counts = new Map<string, number>();
    const members = people(4);
    for (let round = 0; round < 6_000; round += 1) {
      const key = loopFrom(draw(members, secureRng), members[0]).join(">");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }

    expect(counts.size).toBe(6);
    for (const count of counts.values()) {
      expect(count).toBeGreaterThan(800);
      expect(count).toBeLessThan(1_200);
    }
  });

  it("refuses fewer than 2 people", () => {
    expect(() => draw([], secureRng)).toThrow();
    expect(() => draw(["ana"], secureRng)).toThrow();
  });

  it("refuses the same person twice, who could end up drawing themselves", () => {
    expect(() => draw(["ana", "ana", "bruno"], secureRng)).toThrow();
  });
});

function reshaped(result: Reshape) {
  if (!result.ok) throw new Error(result.reason);
  return result;
}

/** Givers who are still there and drew someone else before. */
function changedBetween(before: Assignment[], after: Assignment[]): string[] {
  const receiverBefore = new Map(before.map((pair) => [pair.giverId, pair.receiverId]));
  return after
    .filter((pair) => receiverBefore.has(pair.giverId) && receiverBefore.get(pair.giverId) !== pair.receiverId)
    .map((pair) => pair.giverId)
    .sort();
}

describe("reshape", () => {
  // ana → bruno → carla → diego → elisa → ana
  const chain: Assignment[] = [
    { giverId: "ana", receiverId: "bruno" },
    { giverId: "bruno", receiverId: "carla" },
    { giverId: "carla", receiverId: "diego" },
    { giverId: "diego", receiverId: "elisa" },
    { giverId: "elisa", receiverId: "ana" },
  ];

  it("gives an absent person's giver the absent person's target, and changes nobody else", () => {
    const result = reshaped(reshape(chain, { absent: ["carla"], joining: [] }, secureRng));

    expect(result.chain).toEqual([
      { giverId: "ana", receiverId: "bruno" },
      { giverId: "bruno", receiverId: "diego" },
      { giverId: "diego", receiverId: "elisa" },
      { giverId: "elisa", receiverId: "ana" },
    ]);
    expect(result.changedGivers).toEqual(["bruno"]);
    expect(result.updateCount).toBe(1);
  });

  it("closes a run of absent people with one change, but still counts an Update per absence", () => {
    const result = reshaped(reshape(chain, { absent: ["bruno", "carla"], joining: [] }, secureRng));

    expectSingleLoop(result.chain, ["ana", "diego", "elisa"]);
    expect(result.changedGivers).toEqual(["ana"]);
    expect(result.updateCount).toBe(2);
  });

  it("counts the same Updates whether the absent people sat together or apart", () => {
    const together = reshaped(reshape(chain, { absent: ["bruno", "carla"], joining: [] }, secureRng));
    const apart = reshaped(reshape(chain, { absent: ["bruno", "diego"], joining: [] }, secureRng));

    expect(together.changedGivers).toHaveLength(1);
    expect(apart.changedGivers).toHaveLength(2);
    expect(together.updateCount).toBe(apart.updateCount);
  });

  it("puts a latecomer in an absent person's place, so only that giver changes", () => {
    const result = reshaped(reshape(chain, { absent: ["carla"], joining: ["fabio"] }, secureRng));

    expect(result.chain).toEqual(
      expect.arrayContaining([
        { giverId: "bruno", receiverId: "fabio" },
        { giverId: "fabio", receiverId: "diego" },
      ]),
    );
    expect(result.changedGivers).toEqual(["bruno"]);
    expect(result.updateCount).toBe(1);
  });

  it("fills a run of absent people with as many latecomers, changing only the run's giver", () => {
    const result = reshaped(reshape(chain, { absent: ["bruno", "carla"], joining: ["fabio", "gabi"] }, secureRng));

    expectSingleLoop(result.chain, ["ana", "diego", "elisa", "fabio", "gabi"]);
    expect(result.changedGivers).toEqual(["ana"]);
    expect(result.updateCount).toBe(2);
  });

  it("needs a volunteer for a latecomer beyond the absent people, and changes nobody else", () => {
    expect(reshape(chain, { absent: [], joining: ["fabio"] }, secureRng)).toEqual({ ok: false, reason: "needs_volunteer" });

    const result = reshaped(reshape(chain, { absent: [], joining: ["fabio"], volunteers: ["carla"] }, secureRng));

    expect(result.chain).toEqual(
      expect.arrayContaining([
        { giverId: "carla", receiverId: "fabio" },
        { giverId: "fabio", receiverId: "diego" },
      ]),
    );
    expect(result.changedGivers).toEqual(["carla"]);
    expect(result.updateCount).toBe(1);
  });

  it("asks for a volunteer by counts alone, whether or not the absent people sat together", () => {
    const together = reshape(chain, { absent: ["bruno", "carla"], joining: ["f", "g", "h"] }, secureRng);
    const apart = reshape(chain, { absent: ["bruno", "diego"], joining: ["f", "g", "h"] }, secureRng);

    expect(together).toEqual({ ok: false, reason: "needs_volunteer" });
    expect(apart).toEqual({ ok: false, reason: "needs_volunteer" });
  });

  it("puts every extra latecomer after the one volunteer, who changes once", () => {
    const result = reshaped(
      reshape(chain, { absent: ["carla"], joining: ["fabio", "gabi", "hugo"], volunteers: ["elisa"] }, secureRng),
    );

    expectSingleLoop(result.chain, ["ana", "bruno", "diego", "elisa", "fabio", "gabi", "hugo"]);
    expect(result.changedGivers.sort()).toEqual(["bruno", "elisa"]);
    expect(result.updateCount).toBe(2);
  });

  it("refuses a volunteer who is absent or outside the chain", () => {
    expect(reshape(chain, { absent: ["ana"], joining: ["f", "g"], volunteers: ["ana"] }, secureRng)).toEqual({
      ok: false,
      reason: "volunteer_not_in_chain",
    });
    expect(reshape(chain, { absent: [], joining: ["f"], volunteers: ["zeca"] }, secureRng)).toEqual({
      ok: false,
      reason: "volunteer_not_in_chain",
    });
  });

  it("draws the latecomers afresh when everyone in the chain is absent", () => {
    const result = reshaped(
      reshape(chain, { absent: ["ana", "bruno", "carla", "diego", "elisa"], joining: ["fabio", "gabi"] }, secureRng),
    );

    expectSingleLoop(result.chain, ["fabio", "gabi"]);
    expect(result.changedGivers).toEqual([]);
    expect(result.updateCount).toBe(0);
  });

  it("always leaves one loop through exactly who's there, changing only who had to", () => {
    for (let round = 0; round < 2_000; round += 1) {
      const members = people(2 + randomInt(9));
      const drawn = draw(members, secureRng);
      const absent = members.filter(() => randomInt(3) === 0);
      const joining = Array.from({ length: randomInt(5) }, (_, index) => `late-${index}`);
      const present = members.filter((member) => !absent.includes(member));
      const volunteers = present.filter(() => randomInt(3) === 0);
      const result = reshape(drawn, { absent, joining, volunteers }, secureRng);

      const staying = present.length;
      const extras = staying === 0 ? 0 : Math.max(joining.length - absent.length, 0);
      if (absent.length + joining.length === 0) {
        expect(result).toEqual({ ok: false, reason: "nothing_to_do" });
        continue;
      }
      if (staying + joining.length < 2) {
        expect(result).toEqual({ ok: false, reason: "too_few_people" });
        continue;
      }
      if (extras > 0 && volunteers.length === 0) {
        expect(result).toEqual({ ok: false, reason: "needs_volunteer" });
        continue;
      }
      const { chain: after, changedGivers, updateCount } = reshaped(result);

      expectSingleLoop(after, [...present, ...joining]);
      expect(after.every((pair) => pair.giverId !== pair.receiverId)).toBe(true);
      expect([...changedGivers].sort()).toEqual(changedBetween(drawn, after));
      expect(changedGivers.length).toBeLessThanOrEqual(updateCount);

      // Only the givers of absent people and volunteers ever change.
      const gapGivers = drawn.filter((pair) => present.includes(pair.giverId) && absent.includes(pair.receiverId));
      for (const giver of changedGivers) {
        expect(gapGivers.some((pair) => pair.giverId === giver) || volunteers.includes(giver)).toBe(true);
      }
      expect(updateCount).toBe(staying === 0 ? 0 : absent.length + Math.min(extras, volunteers.length));
    }
  });

  it("refuses someone absent who isn't in the chain", () => {
    expect(reshape(chain, { absent: ["zeca"], joining: [] }, secureRng)).toEqual({ ok: false, reason: "not_in_chain" });
  });

  it("refuses a latecomer who's already in the chain", () => {
    expect(reshape(chain, { absent: [], joining: ["ana"] }, secureRng)).toEqual({
      ok: false,
      reason: "already_in_chain",
    });
  });

  it("refuses leaving fewer than 2 people, since one person can't draw themselves", () => {
    const two: Assignment[] = [
      { giverId: "ana", receiverId: "bruno" },
      { giverId: "bruno", receiverId: "ana" },
    ];

    expect(reshape(two, { absent: ["ana"], joining: [] }, secureRng)).toEqual({ ok: false, reason: "too_few_people" });
  });

  it("refuses doing nothing", () => {
    expect(reshape(chain, { absent: [], joining: [] }, secureRng)).toEqual({ ok: false, reason: "nothing_to_do" });
  });
});
