import { lt, sql } from "drizzle-orm";
import { db, schema } from "@/db";
import { safeTransaction } from "@/domain/events/lock";

const { flowTraces, people } = schema;

const RETENTION_MS = 30 * 24 * 60 * 60_000;

/** Meta's stated target for the endpoint. */
const SLOW_MS = 1_000;

/** A refused request is anyone on the internet, so these can't be allowed to fill the table or take the pool. */
const REFUSED_PER_MINUTE = 60;

/** Screens, actions, codes and states are single words. Anything else isn't one of them, so it isn't stored. */
const LABEL = /^[\w.-]{1,64}$/;

export function traceLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && LABEL.test(value) ? value : "invalid";
}

export interface FlowTrace {
  kind: (typeof schema.flowTraceKind.enumValues)[number];
  /** Becomes the person's ID inside the insert, so a trace costs no extra query and the token is never stored. */
  flowToken?: string;
  action?: unknown;
  screen?: unknown;
  outcome?: unknown;
  totalMs?: number;
  lockMs?: number;
  commitMs?: number;
  clientDisconnected?: boolean;
  metrics?: Record<string, unknown>;
}

const inFlight = new Set<Promise<void>>();

async function insertTrace(trace: FlowTrace, occurredAt: Date): Promise<void> {
  const { flowToken, totalMs, lockMs, commitMs, clientDisconnected, metrics, kind } = trace;
  await db()
    .insert(flowTraces)
    .values({
      occurredAt,
      kind,
      personId: flowToken ? sql`(select ${people.id} from ${people} where ${people.flowToken} = ${flowToken})` : null,
      action: traceLabel(trace.action),
      screen: traceLabel(trace.screen),
      outcome: traceLabel(trace.outcome),
      totalMs,
      lockMs,
      commitMs,
      clientDisconnected,
      metrics,
    });
}

/**
 * Writes a trace without being waited for, so it can't slow down or fail what it describes. A failure logs only
 * the error's name and the Postgres code: Drizzle's message spells out the query's parameters, here the token.
 */
export function recordFlowTrace(trace: FlowTrace): void {
  const write: Promise<void> = insertTrace(trace, new Date())
    .catch((error: unknown) => {
      const { name, cause } = error as Error & { cause?: { code?: string } };
      console.error("[flow] trace not written:", name, cause?.code ?? "");
    })
    .finally(() => inFlight.delete(write));
  inFlight.add(write);
}

/** Resolves once every trace on its way to the database has landed or failed. */
export async function flowTracesSettled(): Promise<void> {
  await Promise.all(inFlight);
}

/** What the route learned about a request, filled in as it gets further. */
export interface SeenFlowRequest {
  /** The signature checked out, so this came from Meta. */
  signed?: boolean;
  flowToken?: string;
  action?: unknown;
  screen?: unknown;
  /** `data.error`, when the client is reporting an error rather than taking a step. */
  clientError?: unknown;
  /** The screen we answered with. */
  answeredScreen?: string;
  lockMs?: number;
  commitMs?: number;
}

let refusedWindow = { startedAt: 0, count: 0 };

function underRefusedCap(now: number): boolean {
  if (now - refusedWindow.startedAt >= 60_000) refusedWindow = { startedAt: now, count: 0 };
  refusedWindow.count += 1;
  return refusedWindow.count <= REFUSED_PER_MINUTE;
}

/** Called once per request, with the response ready: warns if it was slow and records everything but `ping`. */
export function traceFlowRequest(
  seen: SeenFlowRequest,
  { status, totalMs, clientDisconnected }: { status: number; totalMs: number; clientDisconnected: boolean },
): void {
  const answered = status === 200 ? seen.clientError || seen.answeredScreen : undefined;
  const outcome = traceLabel(answered || String(status));
  const action = traceLabel(seen.action);
  const screen = traceLabel(seen.screen);

  if (totalMs > SLOW_MS) console.warn(`[flow] slow request: ${totalMs}ms ${action} ${screen} -> ${outcome}`);
  if (action === "ping") return;
  if (!seen.signed && !underRefusedCap(Date.now())) return;

  recordFlowTrace({
    kind: seen.clientError ? "client_error" : "request",
    flowToken: seen.flowToken,
    action,
    screen,
    outcome,
    totalMs,
    lockMs: seen.lockMs,
    commitMs: seen.commitMs,
    clientDisconnected,
  });
}

/** Run by the tick. Through safeTransaction because the tick logs what a sweep throws. */
export async function pruneFlowTraces(now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - RETENTION_MS);
  await safeTransaction((tx) => tx.delete(flowTraces).where(lt(flowTraces.occurredAt, cutoff)));
}
