import { createGraphSimulator } from "./server";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const port = Number(process.env.SIM_GRAPH_PORT ?? 3131);
const simulator = createGraphSimulator({
  webhookUrl: process.env.SIM_WEBHOOK_URL ?? "http://localhost:3000/api/whatsapp/webhook",
  appSecret: required("WHATSAPP_APP_SECRET"),
  phoneNumberId: required("WHATSAPP_PHONE_NUMBER_ID"),
  accessToken: required("WHATSAPP_ACCESS_TOKEN"),
  stepDelayMs: Number(process.env.SIM_STEP_DELAY_MS ?? 1000),
  pairRateWindowMs: 6000,
});

void simulator.listen(port).then((url) => console.log(`[graph-simulator] GRAPH_BASE_URL=${url}`));

const stop = () => void simulator.close().then(() => process.exit(0));
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
