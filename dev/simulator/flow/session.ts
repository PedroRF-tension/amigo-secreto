import { openResponse, sealRequest, sign } from "./client";
import { validateResponse, visibleComponents, type FlowJson, type FlowScreen, type RequestContext } from "./lint";

export const FLOW_PATH = "/api/whatsapp/flow";
export const WEBHOOK_PATH = "/api/whatsapp/webhook";

export interface SessionDeps {
  flow: FlowJson;
  publicKeyPem: string;
  appSecret: string;
  phoneNumberId: string;
  /** Posts to the real routes: over HTTP in the simulator, directly in tests. */
  post(path: string, body: string, signature: string): Promise<{ status: number; text: string }>;
}

export interface Phone {
  waId: string;
  businessScopedId: string;
  profileName: string;
}

export interface SessionOptions {
  /** Off: reopening resumes the cached screen, because Meta doesn't document whether INIT refires. */
  refireInit?: boolean;
  /** Off: finishing the Flow sends no `nfm_reply`, which must not matter to the Answer. */
  emitReply?: boolean;
}

export interface LogEntry {
  request: string;
  status: number;
  response: unknown;
  problems: string[];
}

export function nfmReplyWebhook(phoneNumberId: string, phone: Phone, responseJson: object, messageId: string): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "simulador",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "5548000000000", phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: phone.profileName }, wa_id: phone.waId, user_id: phone.businessScopedId }],
              messages: [
                {
                  from: phone.waId,
                  from_user_id: phone.businessScopedId,
                  id: messageId,
                  timestamp: String(Math.floor(Date.now() / 1000)),
                  type: "interactive",
                  interactive: {
                    type: "nfm_reply",
                    nfm_reply: { name: "flow", body: "Sent", response_json: JSON.stringify(responseJson) },
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  });
}

async function exchange(deps: SessionDeps, payload: object, context: RequestContext) {
  const sealed = sealRequest({ version: deps.flow.data_api_version, ...payload }, deps.publicKeyPem);
  const raw = JSON.stringify(sealed.body);
  const { status, text } = await deps.post(FLOW_PATH, raw, sign(raw, deps.appSecret));
  if (status !== 200) {
    const hint = status === 427 ? ": 427 disables the button, which would break reopening" : "";
    return { status, response: undefined, problems: [`the endpoint answered HTTP ${status}${hint}`] };
  }
  try {
    const response = openResponse(text, sealed.aesKey, sealed.iv);
    return { status, response, problems: validateResponse(deps.flow, context, response) };
  } catch {
    return { status, response: undefined, problems: ["the response can't be decrypted with the request's key and flipped IV"] };
  }
}

/** WhatsApp's periodic health check. */
export async function pingEndpoint(deps: SessionDeps) {
  return exchange(deps, { action: "ping" }, { action: "ping" });
}

/** One phone walking the Flow: it drives the real routes through the same crypto and signature Meta uses. */
export class FlowSession {
  screen: FlowScreen | null = null;
  data: Record<string, unknown> = {};
  ended = false;
  snackbar: string | null = null;
  problems: string[] = [];
  log: LogEntry[] = [];
  private replies = 0;
  private lastReply: object | null = null;

  constructor(
    private readonly deps: SessionDeps,
    readonly flowToken: string,
    private readonly phone: Phone,
  ) {}

  /** Opens the form. With INIT off, a form that was open before resumes without calling the endpoint. */
  async open({ refireInit = true }: SessionOptions = {}): Promise<void> {
    this.ended = false;
    this.snackbar = null;
    if (!refireInit && this.screen) return;

    const payload = { action: "INIT", flow_token: this.flowToken };
    await this.request("INIT", payload, { action: "INIT" });
  }

  /** Taps the Footer with what's filled in on the current screen. */
  async submit(form: Record<string, unknown> = {}, { emitReply = true }: SessionOptions = {}): Promise<void> {
    const screen = this.screen;
    if (!screen || this.ended) return;
    this.snackbar = null;

    const missing = this.missingField(screen, form);
    if (missing) {
      this.snackbar = `Preencha: ${missing}`;
      return;
    }

    const footer = screen.layout.children.find((c) => c.type === "Footer")!;
    const action = footer["on-click-action"] as { name: string; payload?: Record<string, unknown> };
    const payload = this.resolvePayload(action.payload ?? {}, form);

    if (action.name === "complete") {
      await this.finish({ flow_token: this.flowToken, ...payload }, emitReply);
      return;
    }
    const before = screen.id;
    const body = { action: "data_exchange", screen: before, data: payload, flow_token: this.flowToken };
    const response = await this.request(`data_exchange on ${before}`, body, { action: "data_exchange", from: before });
    if (response?.screen === "SUCCESS") {
      const params = (response.data?.extension_message_response as { params?: object } | undefined)?.params ?? {};
      await this.finish(params, emitReply);
    }
  }

  /** Meta replays webhooks for up to 7 days: sends the last `nfm_reply` again. */
  async replayReply(): Promise<number | null> {
    if (!this.lastReply) {
      this.problems = ["no nfm_reply to replay yet"];
      return null;
    }
    return this.sendReply(this.lastReply, `wamid.sim.${this.flowToken}.${this.replies}`);
  }

  private async finish(reply: object, emitReply: boolean): Promise<void> {
    this.ended = true;
    if (!emitReply) return;
    this.replies += 1;
    this.lastReply = reply;
    const status = await this.sendReply(reply, `wamid.sim.${this.flowToken}.${this.replies}`);
    if (status !== 200) this.problems.push(`the webhook answered HTTP ${status} to nfm_reply`);
  }

  private async sendReply(reply: object, messageId: string): Promise<number> {
    const raw = nfmReplyWebhook(this.deps.phoneNumberId, this.phone, reply, messageId);
    const { status } = await this.deps.post(WEBHOOK_PATH, raw, sign(raw, this.deps.appSecret));
    return status;
  }

  private async request(label: string, payload: object, context: RequestContext) {
    const { status, response, problems } = await exchange(this.deps, payload, context);
    this.problems = problems;
    this.log.push({ request: label, status, response, problems });
    if (status !== 200 || !response) {
      this.snackbar = "Algo deu errado. Tente de novo.";
      return null;
    }
    if (problems.length > 0) {
      await this.notifyError(context, problems);
      return null;
    }

    const answer = response as { screen: string; data?: Record<string, unknown> };
    if (answer.screen !== "SUCCESS") {
      this.screen = this.deps.flow.screens.find((s) => s.id === answer.screen) ?? null;
      this.data = answer.data ?? {};
      const message = this.data.error_message;
      this.snackbar = typeof message === "string" ? message : null;
    }
    return answer;
  }

  /** What the client does after an invalid response: it tells the endpoint and expects an acknowledgement. */
  private async notifyError(context: RequestContext, problems: string[]) {
    const action = context.action === "INIT" ? "INIT" : "data_exchange";
    const body = {
      action,
      flow_token: this.flowToken,
      screen: this.screen?.id,
      data: { error: "payload-schema-error", error_message: problems[0] },
    };
    const { status, response, problems: ack } = await exchange(this.deps, body, { action: "error" });
    this.log.push({ request: "error notification", status, response, problems: ack });
    this.problems.push(...ack);
    this.snackbar = "Algo deu errado. Tente de novo.";
  }

  private resolvePayload(payload: Record<string, unknown>, form: Record<string, unknown>) {
    const entries = Object.entries(payload).flatMap(([key, value]) => {
      const match = typeof value === "string" ? /^\$\{(data|form)\.(\w+)\}$/.exec(value) : null;
      if (!match) return [[key, value]];
      const resolved = match[1] === "form" ? form[match[2]] : this.data[match[2]];
      // An optional field left empty reaches the endpoint without the key.
      return resolved === undefined || resolved === "" ? [] : [[key, resolved]];
    });
    return Object.fromEntries(entries) as Record<string, unknown>;
  }

  private missingField(screen: FlowScreen, form: Record<string, unknown>): string | null {
    const shown = visibleComponents(screen.layout.children, this.data);
    const required = shown.find((c) => c.required === true && isEmpty(form[String(c.name)]));
    return required ? String(required.label) : null;
  }
}

const isEmpty = (value: unknown) =>
  value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
