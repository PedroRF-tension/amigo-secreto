import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db, schema } from "../src/db";
import { formProgress, getPersonAnswer } from "../src/domain/answers";
import { handleFlowRequest } from "../src/whatsapp/flow/handle-request";
import { resetDatabase } from "./helpers/db";
import { collectingEvent } from "./helpers/flow-fixture";

describe("formProgress", () => {
  const openedAt = new Date();

  it.each([
    ["not_opened", { answerStatus: "none", openedAt: null }],
    ["opened", { answerStatus: "none", openedAt }],
    ["completed", { answerStatus: "participating", openedAt }],
  ] as const)("says %s", (expected, person) => {
    expect(formProgress(person)).toBe(expected);
  });
});

describe("getPersonAnswer", () => {
  beforeEach(resetDatabase);

  it("reads what the person answered, with option labels in the Event's order", async () => {
    const { event, person, variations, priceRanges } = await collectingEvent();
    await handleFlowRequest({
      action: "data_exchange",
      screen: "OBSERVATION",
      flow_token: person.flowToken,
      data: {
        name: "Ana Souza",
        ticks: [variations[1].id, variations[0].id],
        price_range: priceRanges[1].id,
        observation: "Sem glúten",
      },
    });

    const answer = await getPersonAnswer(event.id, person.id);
    expect(answer).toMatchObject({
      eventName: "Firma 2026",
      fullName: "Ana Souza",
      answerStatus: "participating",
      observation: "Sem glúten",
      priceRange: "R$ 50 a R$ 100",
      votes: ["Inimigo Secreto", "Amigolate"],
    });
    expect(answer?.answeredAt).toBeInstanceOf(Date);
  });

  it("has no votes or Price Range before an Answer", async () => {
    const { event, person } = await collectingEvent();
    expect(await getPersonAnswer(event.id, person.id)).toMatchObject({ votes: [], priceRange: null, answerStatus: "none" });
  });

  it("keeps an excluded person's votes, because undoing the exclusion restores them", async () => {
    const { event, person, variations, priceRanges } = await collectingEvent();
    await handleFlowRequest({
      action: "data_exchange",
      screen: "OBSERVATION",
      flow_token: person.flowToken,
      data: { name: "Ana", ticks: [variations[0].id], price_range: priceRanges[0].id },
    });
    await db().update(schema.people).set({ override: "exclude" }).where(eq(schema.people.id, person.id));
    expect(await getPersonAnswer(event.id, person.id)).toMatchObject({ override: "exclude", votes: ["Inimigo Secreto"] });
  });

  it("doesn't find a person through another Event", async () => {
    const { person } = await collectingEvent();
    const other = await collectingEvent();
    expect(await getPersonAnswer(other.event.id, person.id)).toBeNull();
  });

  it("never carries the flow token, which is the person's credential", async () => {
    const { event, person } = await collectingEvent();
    expect(JSON.stringify(await getPersonAnswer(event.id, person.id))).not.toContain(person.flowToken);
  });
});
