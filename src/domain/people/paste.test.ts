import { describe, expect, it } from "vitest";
import { parsePaste } from "./paste";

const ANA = "5548999990001";
const BRUNO = "5548999990002";

const phones = (text: string) => parsePaste(text).people.map((p) => p.phone);

describe("parsePaste", () => {
  it("reads one number per line, ignoring blank lines", () => {
    expect(phones("48 99999-0001\n\n  \n(48) 99999-0002\r\n")).toEqual([ANA, BRUNO]);
  });

  it("reads many numbers on one line", () => {
    expect(phones("48999990001, 48999990002")).toEqual([ANA, BRUNO]);
    expect(phones("48999990001; 48999990002")).toEqual([ANA, BRUNO]);
    expect(phones("48999990001 48999990002")).toEqual([ANA, BRUNO]);
    expect(phones("48 99999-0001 48 99999-0002")).toEqual([ANA, BRUNO]);
    expect(phones("+55 48 99999-0001\t+55 48 99999-0002")).toEqual([ANA, BRUNO]);
  });

  it.each([
    "Ana Souza 48 99999-0001",
    "48 99999-0001 Ana Souza",
    "Ana Souza, 48 99999-0001",
    "48 99999-0001, Ana Souza",
    "Ana Souza - 48 99999-0001",
    "48 99999-0001 - Ana Souza",
    "Ana Souza: +55 (48) 99999-0001",
    "~Ana Souza (48) 99999-0001",
  ])("takes the optional name from %s", (line) => {
    expect(parsePaste(line).people).toEqual([
      expect.objectContaining({ phone: ANA, name: "Ana Souza" }),
    ]);
  });

  it("leaves the name empty when there isn't one", () => {
    expect(parsePaste("48 99999-0001").people[0].name).toBeNull();
  });

  it("pairs names and numbers listed together on a line", () => {
    expect(parsePaste("Ana, 48999990001, Bruno, 48999990002").people).toEqual([
      expect.objectContaining({ phone: ANA, name: "Ana" }),
      expect.objectContaining({ phone: BRUNO, name: "Bruno" }),
    ]);
    expect(parsePaste("48999990001, Ana, 48999990002, Bruno").people).toEqual([
      expect.objectContaining({ phone: ANA, name: "Ana" }),
      expect.objectContaining({ phone: BRUNO, name: "Bruno" }),
    ]);
  });

  it("keeps the name clean of the invisible marks WhatsApp adds", () => {
    const [person] = parsePaste("‪Ana‬ ‪+55 48 99999-0001‬").people;
    expect(person).toEqual(expect.objectContaining({ phone: ANA, name: "Ana" }));
  });

  it("reads a wa.me link", () => {
    expect(parsePaste("https://wa.me/5548999990001").people).toEqual([
      expect.objectContaining({ phone: ANA, name: null }),
    ]);
  });

  it("reports every line it can't use, keeping what was typed", () => {
    const result = parsePaste("48 99999-0001\n123\nAna Souza\n20 99999-0001\nNatal 2026");
    expect(result.people.map((p) => p.phone)).toEqual([ANA]);
    expect(result.invalid.map((i) => i.line)).toEqual(["123", "Ana Souza", "20 99999-0001", "Natal 2026"]);
    expect(result.invalid.every((i) => i.reason.length > 0)).toBe(true);
  });

  it("reports a repeated number instead of adding it twice, even without the 9th digit", () => {
    const result = parsePaste("Ana 48 99999-0001\nAninha 48 9999-0001\n+55 48 99999-0001");
    expect(result.people).toEqual([expect.objectContaining({ phone: ANA, name: "Ana" })]);
    expect(result.duplicates.map((d) => d.line)).toEqual(["Aninha 48 9999-0001", "+55 48 99999-0001"]);
  });
});
