import { describe, expect, it } from "vitest";
import { generateJoinCode, JOIN_CODE_LENGTH, joinMessageText, parseJoinCode, whatsappJoinUrl } from "./join-code";

describe("generateJoinCode", () => {
  it("uses only characters nobody misreads", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateJoinCode();
      expect(code).toHaveLength(JOIN_CODE_LENGTH);
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]+$/);
    }
  });
});

describe("parseJoinCode", () => {
  it("reads the code from the message the link prefills", () => {
    expect(parseJoinCode(joinMessageText("Natal da família", "K7P2QX"))).toBe("K7P2QX");
  });

  it("forgives lower case and a space after the #", () => {
    expect(parseJoinCode("quero entrar # k7p2qx")).toBe("K7P2QX");
  });

  it.each([
    ["no # at all", "Quero participar K7P2QX"],
    ["a code too long", "#K7P2QXA"],
    ["a code too short", "#K7P2Q"],
    ["letters the codes never use", "#K7P2QO"],
    ["an ordinary message", "Oi, tudo bem?"],
  ])("ignores %s", (_, text) => {
    expect(parseJoinCode(text)).toBeNull();
  });
});

describe("whatsappJoinUrl", () => {
  it("opens a chat with our number and the join message typed in", () => {
    const url = new URL(whatsappJoinUrl("5548999990000", "Natal & cia", "K7P2QX"));
    expect(url.origin + url.pathname).toBe("https://wa.me/5548999990000");
    expect(url.searchParams.get("text")).toBe("Quero participar do amigo secreto Natal & cia #K7P2QX");
  });
});
