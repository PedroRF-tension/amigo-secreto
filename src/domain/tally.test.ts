import { describe, expect, it } from "vitest";
import { lowestTied, tally, type TallyPerson, type TallySnapshot } from "./tally";

const INIMIGO = "variation-inimigo";
const AMIGOLATE = "variation-amigolate";
const BARATO = "price-barato";
const MEDIO = "price-medio";

function answered(id: string, ticks: string[], priceVoteId: string | null = null): TallyPerson {
  return { id, answerStatus: "participating", override: null, ticks, priceVoteId };
}

function snapshot(people: TallyPerson[], overrides: Partial<TallySnapshot> = {}): TallySnapshot {
  return {
    variations: [
      { id: INIMIGO, position: 0 },
      { id: AMIGOLATE, position: 1 },
    ],
    priceRanges: [
      { id: BARATO, position: 0 },
      { id: MEDIO, position: 1 },
    ],
    people,
    variationOverrideId: null,
    priceRangeOverrideId: null,
    ...overrides,
  };
}

describe("tally: approval voting on Variations", () => {
  it("makes the most-ticked Variation win and leaves out whoever didn't tick it", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO, AMIGOLATE]), answered("bruno", [INIMIGO]), answered("carla", [AMIGOLATE, INIMIGO]), answered("diego", [AMIGOLATE]), answered("elisa", [INIMIGO])]),
    );

    expect(result.variation.winnerId).toBe(INIMIGO);
    expect(result.variation.counts).toEqual([
      { id: INIMIGO, votes: 4 },
      { id: AMIGOLATE, votes: 3 },
    ]);
    expect(result.eligibleIds).toEqual(["ana", "bruno", "carla", "elisa"]);
    expect(result.leftOutIds).toEqual(["diego"]);
  });
});

describe("tally: Price Range", () => {
  it("counts price votes only from people in the winning Variation", () => {
    const result = tally(
      snapshot([
        answered("ana", [INIMIGO], MEDIO),
        answered("bruno", [INIMIGO], MEDIO),
        answered("carla", [AMIGOLATE], BARATO),
      ]),
    );

    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 0 },
      { id: MEDIO, votes: 2 },
    ]);
    expect(result.priceRange.winnerId).toBe(MEDIO);
  });
});

describe("tally: ties", () => {
  it("exposes a tied Variation and decides nothing until the admin picks", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO], MEDIO), answered("bruno", [AMIGOLATE], BARATO)]),
    );

    expect(result.variation.winnerId).toBeNull();
    expect(result.variation.tied).toEqual([INIMIGO, AMIGOLATE]);
    expect(result.eligibleIds).toEqual([]);
    expect(result.leftOutIds).toEqual([]);
    expect(result.priceRange.winnerId).toBeNull();
    expect(result.priceRange.tied).toEqual([]);
  });

  it("calls the first tied Price Range in the wizard's ascending order the lowest", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO], MEDIO), answered("bruno", [INIMIGO], BARATO)], {
        priceRanges: [
          { id: MEDIO, position: 1 },
          { id: BARATO, position: 0 },
        ],
      }),
    );

    expect(result.priceRange.winnerId).toBeNull();
    expect(result.priceRange.tied).toEqual([BARATO, MEDIO]);
    expect(lowestTied(result.priceRange)).toBe(BARATO);
  });

  it("isn't a tie when nobody voted at all", () => {
    const result = tally(snapshot([{ id: "ana", answerStatus: "none", override: null, ticks: [], priceVoteId: null }]));

    expect(result.variation.tied).toEqual([]);
    expect(result.variation.winnerId).toBeNull();
    expect(lowestTied(result.priceRange)).toBeNull();
  });
});

describe("tally: winner overrides", () => {
  const people = [
    answered("ana", [INIMIGO], MEDIO),
    answered("bruno", [INIMIGO], MEDIO),
    answered("carla", [AMIGOLATE], BARATO),
  ];

  it("flags a Variation override that disagrees, and moves everyone and the price with it", () => {
    const result = tally(snapshot(people, { variationOverrideId: AMIGOLATE }));

    expect(result.variation.winnerId).toBe(AMIGOLATE);
    expect(result.variation.overrideId).toBe(AMIGOLATE);
    expect(result.variation.overrideDisagrees).toBe(true);
    expect(result.variation.leaders).toEqual([INIMIGO]);
    expect(result.eligibleIds).toEqual(["carla"]);
    expect(result.leftOutIds).toEqual(["ana", "bruno"]);
    expect(result.priceRange.winnerId).toBe(BARATO);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 1 },
      { id: MEDIO, votes: 0 },
    ]);
  });

  it("doesn't flag an override that matches the Tally", () => {
    const result = tally(snapshot(people, { variationOverrideId: INIMIGO }));

    expect(result.variation.overrideDisagrees).toBe(false);
  });

  it("settles a tie with a pick among the tied, without flagging it", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO]), answered("bruno", [AMIGOLATE])], { variationOverrideId: AMIGOLATE }),
    );

    expect(result.variation.winnerId).toBe(AMIGOLATE);
    expect(result.variation.tied).toEqual([INIMIGO, AMIGOLATE]);
    expect(result.variation.overrideDisagrees).toBe(false);
  });

  it("flags a tie pick once later votes make another option win", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO]), answered("bruno", [AMIGOLATE]), answered("carla", [INIMIGO])], {
        variationOverrideId: AMIGOLATE,
      }),
    );

    expect(result.variation.tied).toEqual([]);
    expect(result.variation.overrideDisagrees).toBe(true);
  });

  it("keeps a Price Range override and flags it against the recalculated count", () => {
    const result = tally(snapshot(people, { priceRangeOverrideId: BARATO }));

    expect(result.priceRange.winnerId).toBe(BARATO);
    expect(result.priceRange.overrideDisagrees).toBe(true);
  });

  it("has nothing to disagree with when nobody voted", () => {
    const result = tally(snapshot([], { variationOverrideId: AMIGOLATE }));

    expect(result.variation.winnerId).toBe(AMIGOLATE);
    expect(result.variation.overrideDisagrees).toBe(false);
  });

  it("ignores an override pointing at an option that no longer exists", () => {
    const result = tally(snapshot(people, { variationOverrideId: "variation-removed" }));

    expect(result.variation.winnerId).toBe(INIMIGO);
    expect(result.variation.overrideId).toBeNull();
    expect(result.variation.overrideDisagrees).toBe(false);
  });
});

describe("tally: excluding someone", () => {
  const people = [
    answered("ana", [INIMIGO], BARATO),
    answered("bruno", [INIMIGO], MEDIO),
    answered("carla", [AMIGOLATE], MEDIO),
    answered("diego", [AMIGOLATE, INIMIGO], MEDIO),
  ];
  const excluding = (id: string) => people.map((p) => (p.id === id ? { ...p, override: "exclude" as const } : p));

  it("removes them and all their votes, which can change the winners", () => {
    const result = tally(snapshot(excluding("diego")));

    expect(result.variation.counts).toEqual([
      { id: INIMIGO, votes: 2 },
      { id: AMIGOLATE, votes: 1 },
    ]);
    expect(result.eligibleIds).toEqual(["ana", "bruno"]);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 1 },
      { id: MEDIO, votes: 1 },
    ]);
    expect(result.priceRange.tied).toEqual([BARATO, MEDIO]);
  });

  it("gives them no Left-out notice, even though they answered", () => {
    const result = tally(snapshot(excluding("carla")));

    expect(result.leftOutIds).toEqual([]);
    expect(result.people.find((p) => p.id === "carla")).toEqual({ id: "carla", eligible: false, reason: "excluded" });
  });

  it("restores their votes when undone, because they were only filtered", () => {
    const undone = excluding("diego").map((p) => (p.id === "diego" ? { ...p, override: null } : p));

    expect(tally(snapshot(undone))).toEqual(tally(snapshot(people)));
    expect(tally(snapshot(undone)).variation.counts[0]).toEqual({ id: INIMIGO, votes: 3 });
  });
});

describe("tally: force-including someone", () => {
  const voters = [answered("ana", [INIMIGO], BARATO), answered("bruno", [INIMIGO], BARATO)];
  const including = (person: Partial<TallyPerson> & { id: string }): TallyPerson => ({
    answerStatus: "none",
    ticks: [],
    priceVoteId: null,
    ...person,
    override: "include",
  });

  it("brings in someone who never answered, adding no vote", () => {
    const result = tally(snapshot([...voters, including({ id: "carla" })]));

    expect(result.eligibleIds).toEqual(["ana", "bruno", "carla"]);
    expect(result.variation.counts[0]).toEqual({ id: INIMIGO, votes: 2 });
    expect(result.priceRange.counts[0]).toEqual({ id: BARATO, votes: 2 });
    expect(result.people.at(-1)).toEqual({ id: "carla", eligible: true, reason: "forced" });
  });

  it("brings in someone who didn't tick the winner, without adding a tick for it", () => {
    const result = tally(
      snapshot([...voters, including({ id: "carla", answerStatus: "participating", ticks: [AMIGOLATE] })]),
    );

    expect(result.eligibleIds).toContain("carla");
    expect(result.leftOutIds).toEqual([]);
    expect(result.variation.counts).toEqual([
      { id: INIMIGO, votes: 2 },
      { id: AMIGOLATE, votes: 1 },
    ]);
  });

  it("counts a price vote they really cast, since they are in the winning Variation now", () => {
    const result = tally(
      snapshot([
        ...voters,
        including({ id: "carla", answerStatus: "participating", ticks: [AMIGOLATE], priceVoteId: MEDIO }),
      ]),
    );

    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 2 },
      { id: MEDIO, votes: 1 },
    ]);
  });

  it("keeps them eligible while the Variation is still undecided, with only a provisional price", () => {
    const result = tally(
      snapshot([
        answered("ana", [INIMIGO], BARATO),
        answered("bruno", [AMIGOLATE], BARATO),
        including({ id: "carla", answerStatus: "participating", ticks: [INIMIGO, AMIGOLATE], priceVoteId: MEDIO }),
      ]),
    );

    expect(result.variation.winnerId).toBeNull();
    expect(result.eligibleIds).toEqual(["carla"]);
    expect(result.priceRangeIsProvisional).toBe(true);
    expect(result.priceRange.winnerId).toBeNull();
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 2 },
      { id: MEDIO, votes: 1 },
    ]);
  });
});

describe("tally: who is in and out, and why", () => {
  it("explains every person", () => {
    const result = tally(
      snapshot([
        answered("ana", [INIMIGO]),
        answered("bruno", [INIMIGO]),
        answered("carla", [AMIGOLATE]),
        { id: "elisa", answerStatus: "none", override: null, ticks: [], priceVoteId: null },
      ]),
    );

    expect(result.people).toEqual([
      { id: "ana", eligible: true, reason: "ticked" },
      { id: "bruno", eligible: true, reason: "ticked" },
      { id: "carla", eligible: false, reason: "no_tick" },
      { id: "elisa", eligible: false, reason: "no_answer" },
    ]);
    expect(result.leftOutIds).toEqual(["carla"]);
  });

  it("leaves those who answered waiting while there is no winner", () => {
    const result = tally(snapshot([answered("ana", [INIMIGO]), answered("bruno", [AMIGOLATE])]));

    expect(result.people).toEqual([
      { id: "ana", eligible: false, reason: "awaiting_winner" },
      { id: "bruno", eligible: false, reason: "awaiting_winner" },
    ]);
  });
});

describe("tally: a single Price Range", () => {
  it("wins without votes, because the form skips that step", () => {
    const result = tally(snapshot([answered("ana", [INIMIGO])], { priceRanges: [{ id: BARATO, position: 0 }] }));

    expect(result.priceRange.winnerId).toBe(BARATO);
    expect(result.priceRange.overrideDisagrees).toBe(false);
  });
});

describe("tally: someone a chain repair removed", () => {
  const circle = [answered("ana", [INIMIGO], BARATO), answered("bruno", [INIMIGO], BARATO), answered("carla", [INIMIGO], MEDIO)];
  const removing = (id: string) => circle.map((p) => (p.id === id ? { ...p, removed: true } : p));

  it("says they left, which isn't the admin's exclusion", () => {
    const result = tally(snapshot(removing("ana")));

    expect(result.people.find((p) => p.id === "ana")).toEqual({ id: "ana", eligible: false, reason: "removed" });
    expect(result.eligibleIds).toEqual(["bruno", "carla"]);
    expect(result.leftOutIds).toEqual([]);
  });

  it("beats a forced include, since they're out either way", () => {
    const forced = removing("ana").map((p) => (p.id === "ana" ? { ...p, override: "include" as const } : p));

    expect(tally(snapshot(forced)).people[0]).toEqual({ id: "ana", eligible: false, reason: "removed" });
  });

  it("keeps the counts the draw was decided on", () => {
    const result = tally(snapshot(removing("ana")));
    const before = tally(snapshot(circle));

    expect(result.variation.counts).toEqual(before.variation.counts);
    expect(result.priceRange.counts).toEqual(before.priceRange.counts);
  });
});

describe("tally: Price Range while the Variation is undecided", () => {
  const OUTRA = "variation-outra";
  const threeVariations = {
    variations: [
      { id: INIMIGO, position: 0 },
      { id: AMIGOLATE, position: 1 },
      { id: OUTRA, position: 2 },
    ],
  };
  const tied = [answered("ana", [INIMIGO], BARATO), answered("bruno", [AMIGOLATE], MEDIO), answered("carla", [INIMIGO, AMIGOLATE], MEDIO)];
  /** Two votes each, so one vote for OUTRA stays out of the tie. */
  const bothAhead = [answered("ana", [INIMIGO], BARATO), answered("bruno", [AMIGOLATE], BARATO), answered("dani", [INIMIGO, AMIGOLATE], BARATO)];

  it("counts everyone in the tied Variations, and marks the count provisional", () => {
    const result = tally(snapshot(tied));

    expect(result.variation.tied).toEqual([INIMIGO, AMIGOLATE]);
    expect(result.priceRangeIsProvisional).toBe(true);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 1 },
      { id: MEDIO, votes: 2 },
    ]);
  });

  it("decides nothing from a provisional count", () => {
    const { priceRange } = tally(snapshot(tied));

    expect(priceRange.leaders).toEqual([]);
    expect(priceRange.tied).toEqual([]);
    expect(priceRange.winnerId).toBeNull();
    expect(priceRange.overrideDisagrees).toBe(false);
  });

  it("shows the vote of the only person who answered, ticking both", () => {
    const result = tally(
      snapshot([answered("ana", [INIMIGO, AMIGOLATE], BARATO), { ...answered("bruno", []), answerStatus: "none" }]),
    );

    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 1 },
      { id: MEDIO, votes: 0 },
    ]);
    expect(result.people[1]).toEqual({ id: "bruno", eligible: false, reason: "no_answer" });
  });

  it("leaves out whoever ticked only a Variation outside the tie", () => {
    const result = tally(
      snapshot([...bothAhead, answered("carla", [OUTRA], MEDIO)], threeVariations),
    );

    expect(result.variation.tied).toEqual([INIMIGO, AMIGOLATE]);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 3 },
      { id: MEDIO, votes: 0 },
    ]);
  });

  it("counts someone forced in, since they're in whichever Variation wins", () => {
    const forced: TallyPerson = { ...answered("carla", [OUTRA], MEDIO), override: "include" };
    const result = tally(snapshot([...bothAhead, forced], threeVariations));

    expect(result.variation.tied).toEqual([INIMIGO, AMIGOLATE]);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 3 },
      { id: MEDIO, votes: 1 },
    ]);
  });

  it("doesn't count someone excluded", () => {
    const excluded: TallyPerson = { ...answered("carla", [INIMIGO, AMIGOLATE], MEDIO), override: "exclude" };
    const result = tally(snapshot([answered("ana", [INIMIGO], BARATO), answered("bruno", [AMIGOLATE], BARATO), excluded]));

    expect(result.priceRange.counts[1]).toEqual({ id: MEDIO, votes: 0 });
  });

  it("keeps a pick and a sole Price Range working as before", () => {
    const picked = tally(snapshot(tied, { priceRangeOverrideId: BARATO }));
    expect(picked.priceRange.winnerId).toBe(BARATO);
    expect(picked.priceRange.overrideDisagrees).toBe(false);

    const sole = tally(snapshot(tied, { priceRanges: [{ id: BARATO, position: 0 }] }));
    expect(sole.priceRange.winnerId).toBe(BARATO);
  });

  it("goes back to the final rule as soon as the Variation has a winner", () => {
    const result = tally(snapshot(tied, { variationOverrideId: AMIGOLATE }));

    expect(result.priceRangeIsProvisional).toBe(false);
    expect(result.priceRange.counts).toEqual([
      { id: BARATO, votes: 0 },
      { id: MEDIO, votes: 2 },
    ]);
    expect(result.priceRange.winnerId).toBe(MEDIO);
  });

  it("is final with a clear winner too", () => {
    expect(tally(snapshot([answered("ana", [INIMIGO], BARATO)])).priceRangeIsProvisional).toBe(false);
  });
});
