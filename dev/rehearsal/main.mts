/**
 * The whole Playwright suite against the production image, with nothing left to skip. A skipped test
 * proves nothing, so a skip fails this run.
 *
 *   npm run rehearsal                                  # every spec at all four viewports
 *   npm run rehearsal -- --project=phone-light draw    # the rest goes to Playwright
 *
 * It builds the image and starts it twice, on databases of its own that it recreates each time: one wired
 * to the simulators, and one like a fresh install, with no WhatsApp and no Events. Needs Postgres running
 * and DATABASE_URL, ADMIN_KEY and HEROUI_AUTH_TOKEN in .env.local. It never touches Meta: WhatsApp env is
 * generated here, and GRAPH_BASE_URL points at the simulator.
 *
 * Ports start at REHEARSAL_PORT (default 3170) and use four: app, fresh install, Graph and Flow simulators.
 * Set REHEARSAL_SKIP_BUILD=1 to reuse the image already built.
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import postgres from "postgres";

const PORT = Number(process.env.REHEARSAL_PORT ?? 3170);
const IMAGE = process.env.REHEARSAL_IMAGE ?? "amigo-secreto:rehearsal";
const OUT = "playwright-report/rehearsal";
const TSX = "node_modules/.bin/tsx";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const adminUrl = required("DATABASE_URL");
required("ADMIN_KEY");
const urls = {
  app: `http://127.0.0.1:${PORT}`,
  fresh: `http://127.0.0.1:${PORT + 1}`,
  graph: `http://127.0.0.1:${PORT + 2}`,
  flow: `http://127.0.0.1:${PORT + 3}`,
};

async function recreateDatabase(suffix: string): Promise<string> {
  const url = new URL(adminUrl);
  const name = `${url.pathname.slice(1)}_${suffix}`;
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`drop database if exists ${name} with (force)`);
  await admin.unsafe(`create database ${name}`);
  await admin.end();
  url.pathname = `/${name}`;
  return url.href;
}

/** dev-env.ts writes the throwaway values for .env.local, one per line. */
function simulatorEnv(): Record<string, string> {
  const lines = execFileSync(TSX, ["dev/simulator/flow/dev-env.ts"], { encoding: "utf-8" }).trim().split("\n");
  return Object.fromEntries(
    lines.map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
}

const running: ChildProcess[] = [];

function start(name: string, command: string, args: string[], env: Record<string, string>): void {
  const log = createWriteStream(`${OUT}/${name}.log`);
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  running.push(child);
}

/** Values go through the environment, so they stay out of `ps` and the image's history. */
function startContainer(name: string, port: number, env: Record<string, string>): void {
  const all = { ...env, PORT: String(port), HOSTNAME: "127.0.0.1", ADMIN_KEY: required("ADMIN_KEY") };
  const flags = Object.keys(all).flatMap((key) => ["-e", key]);
  start(name, "docker", ["run", "--rm", "--network", "host", ...flags, IMAGE], all);
}

async function waitForHealth(url: string): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const healthy = await fetch(`${url}/api/health`).then((response) => response.ok, () => false);
    if (healthy) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${url} never became healthy. See ${OUT}.`);
}

async function stopAll(): Promise<void> {
  await Promise.all(
    running.map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once("exit", () => resolve());
          child.kill("SIGTERM");
        }),
    ),
  );
}

interface JsonSuite {
  suites?: JsonSuite[];
  specs?: { title: string; file: string; tests: { projectName: string; status: string; annotations: { description?: string }[] }[] }[];
}

function skippedTests(report: { suites: JsonSuite[] }): string[] {
  const walk = (suite: JsonSuite): string[] => [
    ...(suite.specs ?? []).flatMap((spec) =>
      spec.tests
        .filter((test) => test.status === "skipped")
        .map((test) => `${test.projectName}: ${spec.file} > ${spec.title} (${test.annotations[0]?.description ?? "no reason"})`),
    ),
    ...(suite.suites ?? []).flatMap(walk),
  ];
  return report.suites.flatMap(walk);
}

function runPlaywright(env: Record<string, string>): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn("node_modules/.bin/playwright", ["test", "--reporter=list,json", ...process.argv.slice(2)], {
      env: { ...process.env, ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: `${OUT}/report.json` },
      stdio: "inherit",
    });
    running.push(child);
    child.once("exit", (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<number> {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  if (!process.env.REHEARSAL_SKIP_BUILD) {
    required("HEROUI_AUTH_TOKEN");
    execFileSync("docker", ["build", "--secret", "id=HEROUI_AUTH_TOKEN,env=HEROUI_AUTH_TOKEN", "-t", IMAGE, "."], {
      stdio: "inherit",
    });
  }

  const [appDatabase, freshDatabase] = [await recreateDatabase("rehearsal"), await recreateDatabase("fresh")];
  const whatsapp = simulatorEnv();

  start("graph-simulator", TSX, ["dev/simulator/graph/main.ts"], {
    ...whatsapp,
    SIM_GRAPH_PORT: String(PORT + 2),
    SIM_WEBHOOK_URL: `${urls.app}/api/whatsapp/webhook`,
  });
  startContainer("app", PORT, {
    ...whatsapp,
    DATABASE_URL: appDatabase,
    GRAPH_BASE_URL: `${urls.graph}/v26.0`,
    // Reaches the panel's heads-up, as it will after go-live.
    WHATSAPP_DISPLAY_NUMBER: "5548900000000",
  });
  startContainer("fresh", PORT + 1, { DATABASE_URL: freshDatabase });
  await Promise.all([waitForHealth(urls.app), waitForHealth(urls.fresh)]);

  execFileSync(TSX, ["scripts/seed.mts", "--reset"], {
    env: { ...process.env, DATABASE_URL: appDatabase },
    stdio: "inherit",
  });
  start("flow-simulator", TSX, ["dev/simulator/flow/server.ts"], {
    ...whatsapp,
    DATABASE_URL: appDatabase,
    SIM_APP_URL: urls.app,
    SIM_FLOW_PORT: String(PORT + 3),
  });

  const code = await runPlaywright({
    BASE_URL: urls.app,
    DATABASE_URL: appDatabase,
    SIM_CONTROL_URL: urls.graph,
    SIM_URL: urls.flow,
    UNCONFIGURED_URL: urls.fresh,
    UNCONFIGURED_DATABASE_URL: freshDatabase,
  });

  if (!existsSync(`${OUT}/report.json`)) return code || 1;
  const skipped = skippedTests(JSON.parse(readFileSync(`${OUT}/report.json`, "utf-8")));
  if (skipped.length > 0) console.error(`\n${skipped.length} skipped, which proves nothing:\n${skipped.join("\n")}`);
  return skipped.length > 0 ? code || 1 : code;
}

let exitCode = 1;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void stopAll().then(() => process.exit(130)));
try {
  exitCode = await main();
} catch (error) {
  console.error((error as Error).message);
} finally {
  await stopAll();
}
process.exit(exitCode);
