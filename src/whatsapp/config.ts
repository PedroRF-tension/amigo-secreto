/** Graph API through the real host. The simulator replaces this through GRAPH_BASE_URL (docs/adr/0002). */
const DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com/v26.0";

export interface WhatsappConfig {
  graphBaseUrl: string;
  accessToken: string;
  phoneNumberId: string;
  appSecret: string;
  webhookVerifyToken: string;
  flowId: string;
  /** PEM, from base64 in the env so its line breaks survive. */
  flowPrivateKeyPem: string;
}

/** Null until every value is set: the panel then shows "WhatsApp não configurado" and blocks sends. */
export function whatsappConfig(env: NodeJS.ProcessEnv = process.env): WhatsappConfig | null {
  const {
    WHATSAPP_ACCESS_TOKEN: accessToken,
    WHATSAPP_PHONE_NUMBER_ID: phoneNumberId,
    WHATSAPP_APP_SECRET: appSecret,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: webhookVerifyToken,
    WHATSAPP_FLOW_ID: flowId,
    WHATSAPP_FLOW_PRIVATE_KEY_BASE64: flowKey,
  } = env;
  if (!accessToken || !phoneNumberId || !appSecret || !webhookVerifyToken || !flowId || !flowKey) return null;

  return {
    graphBaseUrl: (env.GRAPH_BASE_URL || DEFAULT_GRAPH_BASE_URL).replace(/\/$/, ""),
    accessToken,
    phoneNumberId,
    appSecret,
    webhookVerifyToken,
    flowId,
    flowPrivateKeyPem: Buffer.from(flowKey, "base64").toString("utf-8"),
  };
}

/**
 * The WhatsApp number people see, digits with country code. Optional, set at go-live: the heads-up and the
 * Join link need it. Read at runtime, because the Docker build has no env (AGENTS.md).
 */
export function whatsappDisplayNumber(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.WHATSAPP_DISPLAY_NUMBER?.replace(/\D/g, "") || null;
}
