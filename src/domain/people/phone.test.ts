import { describe, expect, it } from "vitest";
import { normalizePhone } from "./phone";

const SAME = { phone: "5548999990001", phoneKey: "554899990001" };

describe("normalizePhone", () => {
  it.each([
    "48999990001",
    "48 99999-0001",
    "(48) 99999-0001",
    "(48)99999.0001",
    "048 99999-0001",
    "0 21 48 99999-0001",
    "5548999990001",
    "55 48 99999-0001",
    "+55 48 99999-0001",
    "+55 (48) 99999-0001",
    "+55 048 99999-0001",
    "0055 48 99999-0001",
  ])("reads %s as the same Brazilian number", (raw) => {
    expect(normalizePhone(raw)).toEqual(SAME);
  });

  it("ignores the invisible marks WhatsApp adds when a number is copied", () => {
    expect(normalizePhone("‪+55 48 99999-0001‬")).toEqual(SAME);
  });

  it("keeps what was typed but gives the 9th digit and its absence one key", () => {
    const withNine = normalizePhone("48 99999-0001");
    const withoutNine = normalizePhone("48 9999-0001");
    expect(withNine?.phone).toBe("5548999990001");
    expect(withoutNine?.phone).toBe("554899990001");
    expect(withNine?.phoneKey).toBe(withoutNine?.phoneKey);
  });

  it("doesn't confuse area code 55 with the country code", () => {
    expect(normalizePhone("55 99999-0001")).toEqual({ phone: "5555999990001", phoneKey: "555599990001" });
    expect(normalizePhone("55 9999-0001")).toEqual({ phone: "555599990001", phoneKey: "555599990001" });
    expect(normalizePhone("+55 55 99999-0001")?.phone).toBe("5555999990001");
  });

  it("keeps a foreign number only when it says so with + or 00", () => {
    expect(normalizePhone("+1 415 555-2671")).toEqual({ phone: "14155552671", phoneKey: "14155552671" });
    expect(normalizePhone("00351 912 345 678")?.phone).toBe("351912345678");
    expect(normalizePhone("1 415 555-2671")).toBeNull();
  });

  it.each([
    ["no area code", "99999-0001"],
    ["too short", "48 9999-001"],
    ["too long", "48 99999-00011"],
    ["an area code that doesn't exist", "20 99999-0001"],
    ["eleven digits without the mobile 9", "48 89999-0001"],
    ["a first digit no number uses", "48 1999-0001"],
    ["a foreign number too long for E.164", "+1234567890123456"],
    ["no digits at all", "abc"],
    ["nothing", ""],
  ])("rejects %s", (_why, raw) => {
    expect(normalizePhone(raw)).toBeNull();
  });
});
