import { describe, expect, it } from "vitest";
import { priceRangesLookOutOfOrder } from "./rules";

describe("priceRangesLookOutOfOrder", () => {
  it.each([
    [["Até R$ 50", "R$ 50 a R$ 100", "R$ 100 a R$ 200", "Acima de R$ 200"]],
    [["R$ 50,00", "R$ 1.000", "R$ 2.500,50"]],
    [["Lembrancinha", "Até 100 reais", "Sem limite"]],
    [["Até R$ 50"]],
  ])("accepts %j", (labels) => {
    expect(priceRangesLookOutOfOrder(labels)).toBe(false);
  });

  it.each([
    [["R$ 100", "R$ 50"]],
    [["R$ 1.000", "R$ 200"]],
    [["Até R$ 50", "Lembrancinha", "Até R$ 20"]],
  ])("flags %j", (labels) => {
    expect(priceRangesLookOutOfOrder(labels)).toBe(true);
  });
});
