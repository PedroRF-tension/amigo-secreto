import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

declare global {
  var __amigoDb: ReturnType<typeof createDb> | undefined;
}

function createDb() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return drizzle(postgres(url, { max: 10, onnotice: () => {} }), { schema });
}

/** Lazily created so `next build` doesn't need a database. Reused across dev hot reloads. */
export function db() {
  globalThis.__amigoDb ??= createDb();
  return globalThis.__amigoDb;
}

/** The type of both `db()` and a transaction, so domain commands can run inside either. */
export type Db = ReturnType<typeof createDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export { schema };
