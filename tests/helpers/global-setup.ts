import postgres from "postgres";
import { runMigrations } from "../../src/lib/migrate";
import { ADMIN_URL, TEST_DATABASE_URL, testDatabaseName } from "./database-url";

/** Creates this checkout's test database if needed and brings it up to date, once per test run. */
export default async function setup() {
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  try {
    const name = testDatabaseName();
    const [existing] = await admin`select 1 from pg_database where datname = ${name}`;
    if (!existing) await admin.unsafe(`create database ${name}`);
  } catch (error) {
    throw new Error(`Postgres isn't reachable. Run: npm run db:up\n${(error as Error).message}`);
  } finally {
    await admin.end();
  }
  await runMigrations(TEST_DATABASE_URL);
}
