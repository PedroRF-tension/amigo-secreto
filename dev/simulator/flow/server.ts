/**
 * Stand-in for a phone opening the Flow (docs/adr/0002). Every request goes through the real routes with
 * Meta's signature and crypto; the page only shows what the session did. Dev-only: `dev` never reaches the image.
 *
 *   npx tsx dev/simulator/flow/dev-env.ts >> .env.local   # once
 *   PORT=3140 npm run dev                                 # or a production build
 *   SIM_APP_URL=http://localhost:3140 npm run sim:flow    # then open http://localhost:3141
 */
import { createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import postgres from "postgres";
import published from "../../../src/whatsapp/flow/flow.json";
import { lintFlow, visibleComponents, type FlowJson } from "./lint";
import { FlowSession, pingEndpoint, type Phone, type SessionDeps } from "./session";

const { WHATSAPP_APP_SECRET, WHATSAPP_FLOW_PRIVATE_KEY_BASE64, WHATSAPP_PHONE_NUMBER_ID, DATABASE_URL } = process.env;
if (!WHATSAPP_APP_SECRET || !WHATSAPP_FLOW_PRIVATE_KEY_BASE64 || !WHATSAPP_PHONE_NUMBER_ID || !DATABASE_URL) {
  console.error("Missing WhatsApp env. Run: npx tsx dev/simulator/flow/dev-env.ts >> .env.local");
  process.exit(1);
}

const APP_URL = (process.env.SIM_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const PORT = Number(process.env.SIM_FLOW_PORT ?? 3141);
const PAGE = readFileSync(new URL("./page.html", import.meta.url), "utf-8");

const flow = published as unknown as FlowJson;
const privateKey = Buffer.from(WHATSAPP_FLOW_PRIVATE_KEY_BASE64, "base64").toString("utf-8");
const sql = postgres(DATABASE_URL, { max: 2, onnotice: () => {} });

const deps: SessionDeps = {
  flow,
  publicKeyPem: createPublicKey(privateKey).export({ type: "spki", format: "pem" }).toString(),
  appSecret: WHATSAPP_APP_SECRET,
  phoneNumberId: WHATSAPP_PHONE_NUMBER_ID,
  async post(path, body, signature) {
    const response = await fetch(`${APP_URL}${path}`, {
      method: "POST",
      body,
      headers: { "x-hub-signature-256": signature },
    });
    return { status: response.status, text: await response.text() };
  },
};

/** One phone per token, kept between opens so a form can resume without INIT. */
const sessions = new Map<string, FlowSession>();

function sessionFor(token: string): FlowSession {
  const known = sessions.get(token);
  if (known) return known;
  const digits = [...token].reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 100_000_000, 7);
  const phone: Phone = {
    waId: `5548${String(digits).padStart(8, "0")}`,
    businessScopedId: `BR.sim.${digits}`,
    profileName: `Perfil ${digits}`,
  };
  const session = new FlowSession(deps, token, phone);
  sessions.set(token, session);
  return session;
}

function view(session: FlowSession) {
  const { screen, data } = session;
  const bound = (value: unknown) => {
    const match = typeof value === "string" ? /^\$\{data\.(\w+)\}$/.exec(value) : null;
    return match ? data[match[1]] : value;
  };
  const children = visibleComponents(screen?.layout.children ?? [], data).map((component) =>
    Object.fromEntries(Object.entries(component).map(([key, value]) => [key, bound(value)])),
  );
  return {
    screen: screen && { id: screen.id, title: screen.title, terminal: Boolean(screen.terminal), children },
    ended: session.ended,
    snackbar: session.snackbar,
    problems: session.problems,
    log: session.log.slice(-10).reverse(),
  };
}

async function people() {
  return sql`
    select p.flow_token as token, e.name as event, e.stage, p.answer_status as answer, p.override,
           coalesce(p.name_override, p.full_name, p.panel_name, p.phone) as name
    from people p join events e on e.id = p.event_id
    order by e.created_at desc, p.created_at`;
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf-8")) : {};
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "GET" && pathname === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(PAGE);
    } else if (request.method === "GET" && pathname === "/sim/inicio") {
      send(response, 200, { lint: lintFlow(flow), people: await people(), target: APP_URL });
    } else if (request.method === "POST" && pathname === "/sim/abrir") {
      const { token, refireInit } = await readJson(request);
      const session = sessionFor(String(token));
      await session.open({ refireInit: refireInit !== false });
      send(response, 200, view(session));
    } else if (request.method === "POST" && pathname === "/sim/enviar") {
      const { token, form, emitReply } = await readJson(request);
      const session = sessionFor(String(token));
      await session.submit(form as Record<string, unknown>, { emitReply: emitReply !== false });
      send(response, 200, view(session));
    } else if (request.method === "POST" && pathname === "/sim/repetir") {
      const { token } = await readJson(request);
      const session = sessionFor(String(token));
      const status = await session.replayReply();
      send(response, 200, { ...view(session), replayStatus: status });
    } else if (request.method === "POST" && pathname === "/sim/ping") {
      send(response, 200, await pingEndpoint(deps));
    } else {
      send(response, 404, { error: "not found" });
    }
  } catch (error) {
    send(response, 500, { error: (error as Error).message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  const problems = lintFlow(flow);
  console.log(`Flow simulator on http://localhost:${PORT}, driving ${APP_URL}`);
  console.log(problems.length ? `flow.json has problems:\n${problems.join("\n")}` : "flow.json passes the lint");
});
