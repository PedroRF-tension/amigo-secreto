import { sql } from "drizzle-orm";
import { db } from "../src/db";
import { runMigrations } from "../src/lib/migrate";
import { seedEvents } from "./lib/seed";

if (process.env.NODE_ENV === "production") throw new Error("Seeds never run in production.");

await runMigrations();
if (process.argv.includes("--reset")) await db().execute(sql`truncate table events cascade`);
const seeded = await seedEvents(db());
console.log(`seeded ${Object.keys(seeded).length} events`);
process.exit(0);
