import { describe, expect, it } from "vitest";
import { headsUpMessage } from "./heads-up";

const event = { name: "Natal da família", organizerName: "Pedro" };

describe("headsUpMessage", () => {
  it("names the organizer, the Event and the WhatsApp number", () => {
    const message = headsUpMessage(event, "5548999990001");
    expect(message).toContain("Pedro");
    expect(message).toContain("Natal da família");
    expect(message).toContain("+55 48 99999-0001");
  });

  it("still reads as a sentence before the number is configured", () => {
    const message = headsUpMessage(event, null);
    expect(message).toContain("Natal da família");
    expect(message).not.toContain("null");
    expect(message).not.toContain("+55");
  });

  it("ends with the Join link when it's on", () => {
    const link = "https://wa.me/5548999990001?text=Quero%20participar%20%23ABC234";
    expect(headsUpMessage(event, "5548999990001", link).endsWith(link)).toBe(true);
  });
});
