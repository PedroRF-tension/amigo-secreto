import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { createGraphSimulator } from "../../dev/simulator/graph/server";
import { POST } from "../../src/app/api/whatsapp/webhook/route";
import { TEST_WHATSAPP } from "./whatsapp";

/** The real webhook route on a real socket, so the simulator signs and posts actual bytes. */
function serveWebhookRoute(): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (typeof value === "string") headers.set(name, value);
      }
      POST(new NextRequest("http://localhost/api/whatsapp/webhook", { method: "POST", body: Buffer.concat(chunks), headers }))
        .then((answer) => {
          response.writeHead(answer.status);
          response.end();
        })
        .catch((error: Error) => {
          console.error(error);
          response.writeHead(500);
          response.end();
        });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/whatsapp/webhook` });
    });
  });
}

/** Simulator and webhook route, both over HTTP. Returns the base URL for stubWhatsappEnv. */
export async function startWhatsappStack(options: { pairRateWindowMs?: number } = {}) {
  const route = await serveWebhookRoute();
  const simulator = createGraphSimulator({ webhookUrl: route.url, ...TEST_WHATSAPP, ...options });
  const graphBaseUrl = await simulator.listen();
  return {
    simulator,
    graphBaseUrl,
    async stop() {
      await simulator.close();
      await new Promise((resolve) => {
        route.server.close(resolve);
        route.server.closeAllConnections();
      });
    },
  };
}
