import { describe, expect, it } from "vitest";
import { displayName, formatPhone, nameForResult } from "./display-name";

const base = { nameOverride: null, fullName: null, panelName: null, phone: "5548999990001" };

describe("displayName", () => {
  it("prefers a correction, then the person's own answer, then the panel name, then the phone", () => {
    expect(displayName({ ...base, nameOverride: "A", fullName: "B", panelName: "C" })).toBe("A");
    expect(displayName({ ...base, fullName: "B", panelName: "C" })).toBe("B");
    expect(displayName({ ...base, panelName: "C" })).toBe("C");
    expect(displayName(base)).toBe("+55 48 99999-0001");
  });
});

describe("nameForResult", () => {
  it("takes a correction, then the person's own answer, and never the panel name", () => {
    expect(nameForResult({ nameOverride: "A", fullName: "B" })).toBe("A");
    expect(nameForResult({ nameOverride: null, fullName: "B" })).toBe("B");
    const onlyAPanelName = { ...base, panelName: "C" };
    expect(nameForResult(onlyAPanelName)).toBeNull();
  });
});

describe("formatPhone", () => {
  it("formats Brazilian numbers with and without the 9th digit", () => {
    expect(formatPhone("5548999990001")).toBe("+55 48 99999-0001");
    expect(formatPhone("554899990001")).toBe("+55 48 9999-0001");
  });

  it("leaves other countries alone", () => {
    expect(formatPhone("14155552671")).toBe("+14155552671");
  });
});
