import { describe, expect, it } from "vitest";
import { classifyFailure } from "./errors";

describe("classifyFailure", () => {
  it("treats 131026 as this person's undeliverable message", () => {
    expect(classifyFailure({ code: 131026 })).toEqual({ kind: "undeliverable" });
  });

  it("treats 131056 as the pair rate limit", () => {
    expect(classifyFailure({ code: 131056 })).toEqual({ kind: "pair_rate" });
  });

  it.each([
    [190, "auth"],
    [10, "auth"],
    [250, "auth"],
    [131005, "auth"],
    [131042, "payment"],
    [131031, "account"],
    [368, "account"],
    [133010, "account"],
    [132068, "flow"],
    [132069, "flow"],
    [132015, "template"],
    [132016, "template"],
    [132001, "template"],
  ])("pauses everything on %i (%s)", (code, category) => {
    expect(classifyFailure({ code })).toEqual({ kind: "global", category });
  });

  it.each([[1], [2], [4], [80007], [130429], [131000], [131016], [131048], [131057], [133004]])(
    "retries the temporary failure %i",
    (code) => {
      expect(classifyFailure({ code })).toEqual({ kind: "transient" });
    },
  );

  it("retries a 5xx or a request that never got an answer", () => {
    expect(classifyFailure({ httpStatus: 503 })).toEqual({ kind: "transient" });
    expect(classifyFailure({})).toEqual({ kind: "transient" });
  });

  it("fails only this message for anything else", () => {
    expect(classifyFailure({ code: 131009, httpStatus: 400 })).toEqual({ kind: "permanent" });
    expect(classifyFailure({ code: 130403 })).toEqual({ kind: "permanent" });
    expect(classifyFailure({ httpStatus: 400 })).toEqual({ kind: "permanent" });
  });
});
