export type GlobalCategory = "auth" | "payment" | "account" | "flow" | "template";

export type FailureClass =
  /** This person can't be reached. Shown on their row, never retried. */
  | { kind: "undeliverable" }
  /** Too many messages to this person in a short time. Retried after a delay. */
  | { kind: "pair_rate" }
  /** Nothing can go out until someone fixes it, so the queue pauses and nobody's row fails. */
  | { kind: "global"; category: GlobalCategory }
  /** Meta or the network is having a moment. Retried with backoff. */
  | { kind: "transient" }
  /** Something about this one message. It fails on that person's row. */
  | { kind: "permanent" };

/** From https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes */
const GLOBAL_CODES: Record<number, GlobalCategory> = {
  0: "auth",
  3: "auth",
  10: "auth",
  190: "auth",
  131005: "auth",
  131042: "payment",
  368: "account",
  131031: "account",
  133010: "account",
  132068: "flow",
  132069: "flow",
  132001: "template",
  132015: "template",
  132016: "template",
};

const TRANSIENT_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131048, 131057, 133004]);

export function classifyFailure({
  code,
  httpStatus,
}: {
  code?: number | null;
  httpStatus?: number | null;
}): FailureClass {
  if (code === 131026) return { kind: "undeliverable" };
  if (code === 131056) return { kind: "pair_rate" };
  if (code != null) {
    if (code in GLOBAL_CODES) return { kind: "global", category: GLOBAL_CODES[code] };
    if (code >= 200 && code <= 299) return { kind: "global", category: "auth" };
    if (TRANSIENT_CODES.has(code)) return { kind: "transient" };
  }
  if (httpStatus === 401 || httpStatus === 403) return { kind: "global", category: "auth" };
  if (code == null && httpStatus == null) return { kind: "transient" };
  if (httpStatus != null && httpStatus >= 500) return { kind: "transient" };
  return { kind: "permanent" };
}
