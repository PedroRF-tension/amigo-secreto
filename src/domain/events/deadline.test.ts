import { describe, expect, it } from "vitest";
import { parseDeadlineInput, toDeadlineInput } from "./deadline";

describe("parseDeadlineInput", () => {
  it("reads the typed time as São Paulo time, whatever the server's clock is set to", () => {
    expect(parseDeadlineInput("2026-12-20T18:30")?.toISOString()).toBe("2026-12-20T21:30:00.000Z");
  });

  it("follows the zone's real offset, such as the summer time Brazil had until 2019", () => {
    expect(parseDeadlineInput("2018-12-20T18:30")?.toISOString()).toBe("2018-12-20T20:30:00.000Z");
  });

  it.each(["", "amanhã", "2026-13-01T10:00", "2026-02-30T10:00", "2026-12-20", "2026-12-20T25:00"])(
    "rejects %j",
    (value) => {
      expect(parseDeadlineInput(value)).toBeNull();
    },
  );
});

describe("toDeadlineInput", () => {
  it("shows a moment as São Paulo time in the input's format", () => {
    expect(toDeadlineInput(new Date("2026-12-20T21:30:00Z"))).toBe("2026-12-20T18:30");
  });

  it("shows midnight as 00:00, not 24:00", () => {
    expect(toDeadlineInput(new Date("2026-12-21T03:00:00Z"))).toBe("2026-12-21T00:00");
  });

  it("round-trips with parseDeadlineInput", () => {
    const value = "2027-01-15T09:05";
    expect(toDeadlineInput(parseDeadlineInput(value)!)).toBe(value);
  });
});
