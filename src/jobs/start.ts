import { getBoss, TICK_QUEUE } from "./boss";
import { startOutboxWorker } from "./outbox";
import { runTick } from "./tick";

/** How long in-flight requests get to finish after SIGTERM, before pg-boss stops. */
const DRAIN_MS = 1_500;

/**
 * Starts the in-process workers and handles SIGTERM ourselves: without NEXT_MANUAL_SIG_HANDLE,
 * Next's own handler exits the process without waiting for ours.
 */
export async function startJobs(): Promise<void> {
  const boss = await getBoss();
  await boss.work(TICK_QUEUE, () => runTick());
  await startOutboxWorker(boss);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`[shutdown] ${signal} received, draining`);
    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    try {
      await boss.stop({ graceful: true, timeout: 10_000 });
      console.log("[shutdown] jobs stopped cleanly");
      process.exit(0);
    } catch (error) {
      console.error("[shutdown] failed:", (error as Error).message);
      process.exit(1);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}
