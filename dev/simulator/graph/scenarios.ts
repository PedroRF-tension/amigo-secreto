export interface ScriptedStatus {
  status: "sent" | "delivered" | "read" | "failed";
  /** For `failed`: Meta's error code. */
  code?: number;
}

/** What happens to one send: how the API answers it, and which webhooks follow. */
export interface Scenario {
  response: { ok: true } | { ok: false; httpStatus: number; code?: number; title?: string };
  statuses: ScriptedStatus[];
  /** Posts the webhooks and waits for them before answering the send. */
  beforeResponse?: boolean;
}

const ACCEPTED = { ok: true } as const;
const refused = (code: number, title: string, httpStatus = 400): Scenario => ({
  response: { ok: false, httpStatus, code, title },
  statuses: [],
});

export const SCENARIOS = {
  normal: { response: ACCEPTED, statuses: [{ status: "sent" }, { status: "delivered" }, { status: "read" }] },
  never_read: { response: ACCEPTED, statuses: [{ status: "sent" }, { status: "delivered" }] },
  silent: { response: ACCEPTED, statuses: [] },
  duplicates: {
    response: ACCEPTED,
    statuses: [
      { status: "sent" },
      { status: "sent" },
      { status: "delivered" },
      { status: "delivered" },
      { status: "read" },
      { status: "read" },
    ],
  },
  reordered: { response: ACCEPTED, statuses: [{ status: "read" }, { status: "delivered" }, { status: "sent" }] },
  status_before_response: {
    response: ACCEPTED,
    statuses: [{ status: "sent" }, { status: "delivered" }, { status: "read" }],
    beforeResponse: true,
  },
  skipped_delivered: { response: ACCEPTED, statuses: [{ status: "sent" }, { status: "read" }] },
  undeliverable_131026: {
    response: ACCEPTED,
    statuses: [{ status: "sent" }, { status: "failed", code: 131026 }],
  },
  undeliverable_131026_refused: refused(131026, "Message undeliverable"),
  pair_rate_131056: { response: ACCEPTED, statuses: [{ status: "failed", code: 131056 }] },
  pair_rate_131056_before_response: {
    response: ACCEPTED,
    statuses: [{ status: "failed", code: 131056 }],
    beforeResponse: true,
  },
  pair_rate_131056_refused: refused(131056, "Pair rate limit hit"),
  flow_throttled_132069: { response: ACCEPTED, statuses: [{ status: "failed", code: 132069 }] },
  flow_throttled_132069_refused: refused(132069, "Flow is throttled"),
  server_error_5xx: { response: { ok: false, httpStatus: 500 }, statuses: [] },
} satisfies Record<string, Scenario>;

export type ScenarioName = keyof typeof SCENARIOS;
