import { runMigrations } from "../src/lib/migrate";

await runMigrations();
console.log("migrations applied");
process.exit(0);
