import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { checkSend, type Violation } from "./check-send";
import { SCENARIOS, type Scenario, type ScenarioName, type ScriptedStatus } from "./scenarios";

export interface GraphSimulatorOptions {
  /** The real webhook route. */
  webhookUrl: string;
  appSecret: string;
  phoneNumberId: string;
  accessToken: string;
  /** Pause between a send's webhooks, so a person can watch them arrive. */
  stepDelayMs?: number;
  /** Refuses with 131056 like Meta when a number gets 2 messages within this window. */
  pairRateWindowMs?: number;
}

/** A free-form text, as the app sends inside the service window. */
export interface RecordedText {
  to: string;
  body: string;
}

/** A message a person sent us, which opens their 24-hour service window. */
export interface InboundText {
  from: string;
  body: string;
  /** WhatsApp's profile name, sent in the webhook's `contacts`. */
  name?: string;
}

export interface RecordedSend {
  to: string;
  template: unknown;
  /** The `interactive` object, for a Flow sent inside the service window. */
  interactive?: unknown;
  callbackData: string | null;
  wamid: string | null;
  refused: Violation | null;
}

interface Scripted {
  scenario: Scenario;
  to?: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SERVICE_WINDOW_MS = 24 * 60 * 60_000;

/** Meta matches a Brazilian number with or without its 9th digit, and `wa_id` drops it (docs/adr/0005). */
const sameNumberKey = (digits: string) => (/^55\d{10,11}$/.test(digits) ? `${digits.slice(0, 4)}${digits.slice(-8)}` : digits);

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

function graphError(response: ServerResponse, status: number, code: number, message: string): void {
  json(response, status, {
    error: { message, type: "OAuthException", code, error_data: { messaging_product: "whatsapp", details: message }, fbtrace_id: "simulator" },
  });
}

/** Acts as Graph API at GRAPH_BASE_URL and posts signed webhooks to the real route (docs/adr/0002). */
export function createGraphSimulator(options: GraphSimulatorOptions) {
  const { accessToken, appSecret, phoneNumberId, stepDelayMs = 0, webhookUrl } = options;
  const pairRateWindowMs = options.pairRateWindowMs ?? 0;

  let server: Server | null = null;
  let scripts: Scripted[] = [];
  const sends: RecordedSend[] = [];
  const texts: RecordedText[] = [];
  const reads: string[] = [];
  const webhookResponses: number[] = [];
  const lastAcceptedAt = new Map<string, number>();
  /** When each number last wrote to us, by `sameNumberKey`. */
  const windowOpenedAt = new Map<string, number>();
  const inFlight = new Set<Promise<void>>();

  function nextScenario(to: string): Scenario {
    const index = scripts.findIndex((script) => script.to === to || script.to === undefined);
    if (index === -1) return SCENARIOS.normal;
    const [script] = scripts.splice(index, 1);
    return script.scenario;
  }

  /** Posts one `messages` change to the real route, signed like Meta. Resolves to the HTTP status. */
  async function postMessagesChange(value: Record<string, unknown>): Promise<number> {
    const raw = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "simulated-waba",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: { display_phone_number: "5548000000000", phone_number_id: phoneNumberId },
                ...value,
              },
            },
          ],
        },
      ],
    });
    const signature = createHmac("sha256", appSecret).update(raw).digest("hex");
    const response = await fetch(webhookUrl, {
      method: "POST",
      body: raw,
      headers: { "Content-Type": "application/json", "X-Hub-Signature-256": `sha256=${signature}` },
    });
    webhookResponses.push(response.status);
    return response.status;
  }

  async function postStatus(send: RecordedSend, wamid: string, scripted: ScriptedStatus): Promise<void> {
    const status = await postMessagesChange({
      statuses: [
        {
          id: wamid,
          status: scripted.status,
          timestamp: String(Math.floor(Date.now() / 1000)),
          recipient_id: send.to,
          ...(send.callbackData ? { biz_opaque_callback_data: send.callbackData } : {}),
          ...(scripted.code ? { errors: [{ code: scripted.code, title: `Simulated ${scripted.code}` }] } : {}),
        },
      ],
    });
    console.log(`[graph-simulator] webhook ${scripted.status} ${wamid} -> ${status}`);
  }

  /**
   * A person writing to us, as when they send a Join link's message. Opens their service window, then posts
   * the webhook. The same wamid can be passed again to replay it, as Meta does.
   */
  async function inbound(text: InboundText, wamid = `wamid.sim.in.${randomUUID()}`): Promise<{ wamid: string; status: number }> {
    windowOpenedAt.set(sameNumberKey(text.from), Date.now());
    const status = await postMessagesChange({
      contacts: [{ wa_id: text.from, profile: { name: text.name ?? "Pessoa Simulada" } }],
      messages: [
        {
          from: text.from,
          id: wamid,
          timestamp: String(Math.floor(Date.now() / 1000)),
          type: "text",
          text: { body: text.body },
        },
      ],
    });
    console.log(`[graph-simulator] inbound ${wamid} -> ${status}`);
    return { wamid, status };
  }

  async function postStatuses(send: RecordedSend, wamid: string, statuses: ScriptedStatus[]): Promise<void> {
    for (const [index, scripted] of statuses.entries()) {
      if (index > 0 && stepDelayMs > 0) await sleep(stepDelayMs);
      await postStatus(send, wamid, scripted).catch((error: Error) => {
        webhookResponses.push(0);
        console.error(`[graph-simulator] webhook failed: ${error.message}`);
      });
    }
  }

  async function handleSend(request: IncomingMessage, response: ServerResponse, phoneId: string): Promise<void> {
    if (request.headers.authorization !== `Bearer ${accessToken}`) {
      return graphError(response, 401, 190, "Token de acesso inválido");
    }
    if (phoneId !== phoneNumberId) return graphError(response, 400, 100, "Número de telefone desconhecido");

    let body: Record<string, unknown>;
    try {
      body = JSON.parse((await readBody(request)).toString("utf-8"));
    } catch {
      return graphError(response, 400, 100, "JSON inválido");
    }

    if (body.status === "read") {
      if (body.messaging_product !== "whatsapp" || typeof body.message_id !== "string") {
        return graphError(response, 400, 100, "Marcar como lida precisa de messaging_product e message_id");
      }
      reads.push(body.message_id);
      return json(response, 200, { success: true });
    }

    const to = String(body.to ?? "");
    const windowOpen = Date.now() - (windowOpenedAt.get(sameNumberKey(to)) ?? -Infinity) < SERVICE_WINDOW_MS;
    if (body.type === "text") {
      const text = (body.text as { body?: unknown } | undefined)?.body;
      if (body.messaging_product !== "whatsapp" || !/^\d{8,15}$/.test(to)) return graphError(response, 400, 100, "Envio inválido");
      if (typeof text !== "string" || !text.trim() || text.length > 4096) return graphError(response, 400, 100, "Texto inválido");
      texts.push({ to, body: text });
      return json(response, 200, accepted(to, `wamid.sim.${randomUUID()}`));
    }

    const send: RecordedSend = {
      to,
      template: body.template,
      ...(body.interactive !== undefined && { interactive: body.interactive }),
      callbackData: typeof body.biz_opaque_callback_data === "string" ? body.biz_opaque_callback_data : null,
      wamid: null,
      refused: null,
    };
    sends.push(send);

    const violation =
      checkSend(body) ??
      (body.type === "interactive" && !windowOpen
        ? { code: 131047, message: "Re-engagement message: more than 24 hours since the customer last replied" }
        : null);
    if (violation) {
      send.refused = violation;
      return graphError(response, 400, violation.code, violation.message);
    }

    const scenario = nextScenario(to);
    if (!scenario.response.ok) {
      const { code, httpStatus, title } = scenario.response;
      if (code === undefined) {
        response.writeHead(httpStatus);
        response.end("Simulated server error");
        return;
      }
      send.refused = { code, message: title ?? "" };
      return graphError(response, httpStatus, code, title ?? "Simulated error");
    }

    if (pairRateWindowMs > 0 && Date.now() - (lastAcceptedAt.get(to) ?? 0) < pairRateWindowMs) {
      send.refused = { code: 131056, message: "Pair rate limit hit" };
      return graphError(response, 400, 131056, "Pair rate limit hit");
    }
    lastAcceptedAt.set(to, Date.now());

    const wamid = `wamid.sim.${randomUUID()}`;
    send.wamid = wamid;
    console.log(`[graph-simulator] accepted ${wamid}`);

    if (scenario.beforeResponse) {
      await postStatuses(send, wamid, scenario.statuses);
      json(response, 200, accepted(to, wamid));
      return;
    }
    json(response, 200, accepted(to, wamid));
    const posting = postStatuses(send, wamid, scenario.statuses).finally(() => inFlight.delete(posting));
    inFlight.add(posting);
  }

  const accepted = (to: string, wamid: string) => ({
    messaging_product: "whatsapp",
    contacts: [{ input: to, wa_id: to }],
    messages: [{ id: wamid, message_status: "accepted" }],
  });

  /** Lets a browser test or a person script the next sends without importing anything. */
  async function handleControl(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    if (path === "/__sim/sends" && request.method === "GET") return json(response, 200, sends);
    if (path === "/__sim/courtesy" && request.method === "GET") return json(response, 200, { texts, reads });
    if (path === "/__sim/health" && request.method === "GET") return json(response, 200, { ok: true });
    if (path === "/__sim/inbound" && request.method === "POST") {
      const { from, body, name, wamid } = JSON.parse((await readBody(request)).toString("utf-8")) as InboundText & {
        wamid?: string;
      };
      if (typeof from !== "string" || !/^\d{8,15}$/.test(from) || typeof body !== "string") {
        return json(response, 400, { error: "Send { from: digits, body: text, name?, wamid? }" });
      }
      return json(response, 200, await inbound({ from, body, name }, wamid));
    }
    if (path === "/__sim/reset" && request.method === "POST") {
      reset();
      return json(response, 200, { ok: true });
    }
    if (path === "/__sim/script" && request.method === "POST") {
      const { scenario, times, to } = JSON.parse((await readBody(request)).toString("utf-8")) as {
        scenario: ScenarioName;
        to?: string;
        times?: number;
      };
      if (!(scenario in SCENARIOS)) return json(response, 400, { error: `Unknown scenario: ${scenario}` });
      script(scenario, { to, times });
      return json(response, 200, { ok: true });
    }
    json(response, 404, { error: "Not found" });
  }

  function script(scenario: ScenarioName | Scenario, target: { to?: string; times?: number } = {}): void {
    const resolved = typeof scenario === "string" ? SCENARIOS[scenario] : scenario;
    for (let i = 0; i < (target.times ?? 1); i++) scripts.push({ scenario: resolved, to: target.to });
  }

  function reset(): void {
    scripts = [];
    sends.length = 0;
    texts.length = 0;
    reads.length = 0;
    webhookResponses.length = 0;
    lastAcceptedAt.clear();
    windowOpenedAt.clear();
  }

  return {
    sends,
    texts,
    reads,
    webhookResponses,
    script,
    reset,
    inbound,

    /** Resolves to the base URL, which is what GRAPH_BASE_URL should hold. */
    listen(port = 0): Promise<string> {
      return new Promise((resolve) => {
        server = createServer((request, response) => {
          const path = new URL(request.url ?? "/", "http://simulator").pathname;
          const send = /^(?:\/v[\d.]+)?\/([^/]+)\/messages$/.exec(path);
          const handling =
            send && request.method === "POST"
              ? handleSend(request, response, send[1])
              : handleControl(request, response, path);
          handling.catch((error: Error) => {
            console.error(`[graph-simulator] ${error.message}`);
            if (!response.headersSent) response.writeHead(500);
            response.end();
          });
        });
        server.listen(port, "127.0.0.1", () => {
          resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}/v26.0`);
        });
      });
    },

    /** Waits for every scripted webhook that has been started. */
    async settled(): Promise<void> {
      while (inFlight.size > 0) await Promise.all(inFlight);
    },

    close(): Promise<void> {
      return new Promise((resolve) => {
        if (!server) return resolve();
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

export type GraphSimulator = ReturnType<typeof createGraphSimulator>;
