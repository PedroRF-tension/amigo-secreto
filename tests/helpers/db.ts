import { sql } from "drizzle-orm";
import { db } from "../../src/db";
import { flowTracesSettled } from "../../src/whatsapp/traces";

/** Empties every table the app owns. Call in beforeEach for integration tests. */
export async function resetDatabase(): Promise<void> {
  // A trace still on its way holds flow_traces and wants people, which the truncate holds: a deadlock.
  await flowTracesSettled();
  await db().execute(
    sql`truncate table events, message_statuses, system_flags, admin_sessions, rate_limits, inbound_messages cascade`,
  );
}
