import { randomInt } from "node:crypto";
import { vi } from "vitest";
import { db, schema } from "../../src/db";
import { generateToken } from "../../src/lib/crypto";

const { events, people } = schema;

export const TEST_WHATSAPP = {
  accessToken: "test-access-token",
  phoneNumberId: "100200300",
  appSecret: "test-app-secret",
};

/** Points the app at a Graph base URL, as production config would. */
export function stubWhatsappEnv({ graphBaseUrl }: { graphBaseUrl: string }): void {
  vi.stubEnv("GRAPH_BASE_URL", graphBaseUrl);
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", TEST_WHATSAPP.accessToken);
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", TEST_WHATSAPP.phoneNumberId);
  vi.stubEnv("WHATSAPP_APP_SECRET", TEST_WHATSAPP.appSecret);
  vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "test-verify-token");
  vi.stubEnv("WHATSAPP_FLOW_ID", "test-flow");
  vi.stubEnv("WHATSAPP_FLOW_PRIVATE_KEY_BASE64", "a2V5");
}

export async function createEvent(values: Partial<typeof events.$inferInsert> = {}) {
  const [event] = await db()
    .insert(events)
    .values({ name: "Natal da família", organizerName: "Pedro", ...values })
    .returning();
  return event;
}

export async function addPerson(eventId: string, values: Partial<typeof people.$inferInsert> = {}) {
  const phone = `55489${String(randomInt(10_000_000, 99_999_999))}`;
  const [person] = await db()
    .insert(people)
    .values({
      eventId,
      phone,
      phoneKey: `5548${phone.slice(-8)}`,
      flowToken: generateToken(),
      consentAt: new Date(),
      ...values,
    })
    .returning();
  return person;
}
