import { PgBoss } from "pg-boss";

declare global {
  var __amigoBoss: Promise<PgBoss> | undefined;
}

export const TICK_QUEUE = "tick";
const TICK_CRON = "* * * * *";
export const TIME_ZONE = "America/Sao_Paulo";

/** The process-wide pg-boss instance. One container, so it always supervises and runs cron. */
export function getBoss(): Promise<PgBoss> {
  globalThis.__amigoBoss ??= startBoss().catch((error) => {
    globalThis.__amigoBoss = undefined;
    throw error;
  });
  return globalThis.__amigoBoss;
}

async function startBoss(): Promise<PgBoss> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");

  const boss = new PgBoss({ connectionString, max: 4 });
  boss.on("error", (error) => console.error("[pg-boss]", (error as Error).message));
  await boss.start();
  await ensureQueue(boss, TICK_QUEUE, { retryLimit: 0, expireInSeconds: 5 * 60 });
  await boss.schedule(TICK_QUEUE, TICK_CRON, null, { tz: TIME_ZONE });
  return boss;
}

export async function ensureQueue(
  boss: PgBoss,
  name: string,
  options: Parameters<PgBoss["createQueue"]>[1] = {},
): Promise<void> {
  if (await boss.getQueue(name)) return;
  try {
    await boss.createQueue(name, options);
  } catch (error) {
    // During a rolling deploy two containers may create it at the same time.
    if (!(await boss.getQueue(name))) throw error;
  }
}
