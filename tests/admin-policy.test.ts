import { describe, expect, it } from "vitest";
import { adminKeyMatches, isAdminKeyConfigured } from "../src/lib/admin/policy";

const KEY = "x".repeat(32);

describe("isAdminKeyConfigured", () => {
  it("needs a key of at least 32 characters", () => {
    expect(isAdminKeyConfigured(KEY)).toBe(true);
    expect(isAdminKeyConfigured("short")).toBe(false);
    expect(isAdminKeyConfigured("")).toBe(false);
    expect(isAdminKeyConfigured(undefined)).toBe(false);
  });
});

describe("adminKeyMatches", () => {
  it("accepts only the exact key", () => {
    expect(adminKeyMatches(KEY, KEY)).toBe(true);
    expect(adminKeyMatches(`${KEY}x`, KEY)).toBe(false);
    expect(adminKeyMatches("", KEY)).toBe(false);
  });
});
