import { createHash } from "node:crypto";

const SERVER = process.env.TEST_POSTGRES_SERVER ?? "postgres://amigo:amigo@127.0.0.1:55433";

/** One database per checkout, so parallel worktrees can run tests at the same time. */
export function testDatabaseName(): string {
  return `amigo_test_${createHash("sha1").update(process.cwd()).digest("hex").slice(0, 10)}`;
}

export const ADMIN_URL = `${SERVER}/amigo`;
export const TEST_DATABASE_URL = `${SERVER}/${testDatabaseName()}`;
