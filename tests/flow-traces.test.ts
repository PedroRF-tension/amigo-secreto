import { generateKeyPairSync } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openResponse, sealRequest, sign } from "../dev/simulator/flow/client";
import { db, schema } from "../src/db";
import { POST } from "../src/app/api/whatsapp/flow/route";
import { POST as postWebhook } from "../src/app/api/whatsapp/webhook/route";
import { flowTracesSettled } from "../src/whatsapp/traces";
import { resetDatabase } from "./helpers/db";
import { collectingEvent } from "./helpers/flow-fixture";

const { events, flowTraces, people } = schema;

const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const SECRET = "app-secret";

const ENV = {
  // Nothing in these tests may reach Graph, and this port refuses anything that tries.
  GRAPH_BASE_URL: "http://127.0.0.1:9/v26.0",
  WHATSAPP_ACCESS_TOKEN: "token",
  WHATSAPP_PHONE_NUMBER_ID: "ours",
  WHATSAPP_APP_SECRET: SECRET,
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify",
  WHATSAPP_FLOW_ID: "our-flow",
  WHATSAPP_FLOW_PRIVATE_KEY_BASE64: Buffer.from(privateKey).toString("base64"),
};

const postRaw = (body: string, signature: string | null = sign(body, SECRET), signal?: AbortSignal) =>
  POST(
    new NextRequest("http://localhost/api/whatsapp/flow", {
      method: "POST",
      body,
      headers: signature ? { "x-hub-signature-256": signature } : {},
      signal,
    }),
  );

async function exchange(payload: unknown, signal?: AbortSignal) {
  const sealed = sealRequest(payload, publicKey);
  const response = await postRaw(JSON.stringify(sealed.body), undefined, signal);
  return { response, opened: async () => openResponse(await response.text(), sealed.aesKey, sealed.iv) };
}

async function traces() {
  await flowTracesSettled();
  return db().select().from(flowTraces).orderBy(asc(flowTraces.id));
}

const finalStep = (token: string, variationId: string, priceRangeId: string) => ({
  action: "data_exchange",
  screen: "OBSERVATION",
  flow_token: token,
  data: { name: "Ana Souza", ticks: [variationId], price_range: priceRangeId, observation: "Alergia a amendoim" },
});

describe("traces of Flow requests", () => {
  beforeEach(async () => {
    await resetDatabase();
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("records opening the form, against the person, with what we answered", async () => {
    const { person } = await collectingEvent();
    await exchange({ action: "INIT", flow_token: person.flowToken });

    const [trace, ...others] = await traces();
    expect(others).toEqual([]);
    expect(trace).toMatchObject({
      personId: person.id,
      kind: "request",
      action: "INIT",
      screen: null,
      outcome: "NAME",
    });
    expect(trace.occurredAt).toBeInstanceOf(Date);
    expect(trace.totalMs).toBeGreaterThanOrEqual(0);
    expect(trace.lockMs).toBeGreaterThanOrEqual(0);
  });

  it("reads as a timeline: opened, each step, then the final step", async () => {
    const { person, variations, priceRanges } = await collectingEvent();
    const token = person.flowToken;
    const step = (screen: string, data: object) => exchange({ action: "data_exchange", screen, flow_token: token, data });

    await exchange({ action: "INIT", flow_token: token });
    await step("NAME", { name: "Ana" });
    await step("VARIATIONS", { name: "Ana", ticks: [variations[0].id] });
    await step("PRICE_RANGE", { name: "Ana", ticks: [variations[0].id], price_range: priceRanges[0].id });
    await exchange(finalStep(token, variations[0].id, priceRanges[0].id));

    expect((await traces()).map(({ action, screen, outcome }) => [action, screen, outcome])).toEqual([
      ["INIT", null, "NAME"],
      ["data_exchange", "NAME", "VARIATIONS"],
      ["data_exchange", "VARIATIONS", "PRICE_RANGE"],
      ["data_exchange", "PRICE_RANGE", "OBSERVATION"],
      ["data_exchange", "OBSERVATION", "SUCCESS"],
    ]);
  });

  it("doesn't record the health check", async () => {
    await exchange({ action: "ping" });
    expect(await traces()).toEqual([]);
  });

  it("tells a saved Answer from a retry of it: only the first one committed anything", async () => {
    const { person, variations, priceRanges } = await collectingEvent();
    const final = finalStep(person.flowToken, variations[0].id, priceRanges[0].id);
    await exchange(final);
    await exchange(final);

    const [first, retry] = await traces();
    expect(first).toMatchObject({ outcome: "SUCCESS", commitMs: expect.any(Number) });
    expect(retry).toMatchObject({ outcome: "SUCCESS", commitMs: null });
  });

  describe("failures with a known status", () => {
    it("records a bad signature, with nothing about who sent it", async () => {
      const { body } = sealRequest({ action: "INIT", flow_token: "whoever" }, publicKey);
      await postRaw(JSON.stringify(body), "sha256=00");

      expect(await traces()).toMatchObject([{ kind: "request", personId: null, action: null, screen: null, outcome: "432" }]);
    });

    it("records a body it can't decrypt", async () => {
      await postRaw("not json");
      expect(await traces()).toMatchObject([{ kind: "request", personId: null, action: null, outcome: "421" }]);
    });

    it("records an action it doesn't know, against the person", async () => {
      const { person } = await collectingEvent();
      await exchange({ action: "BACK", screen: "NAME", flow_token: person.flowToken });

      expect(await traces()).toMatchObject([{ personId: person.id, action: "BACK", screen: "NAME", outcome: "400" }]);
    });

    it("records a database failure against the person, with the time it took", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await db().execute(sql`
        create function refuse_answer() returns trigger language plpgsql as
        $$ begin raise exception 'database is down'; end $$
      `);
      await db().execute(sql`create trigger refuse_answer before update on people for each row execute function refuse_answer()`);
      try {
        const { response } = await exchange(finalStep(person.flowToken, variations[0].id, priceRanges[0].id));
        expect(response.status).toBe(500);

        const [trace] = await traces();
        expect(trace).toMatchObject({
          personId: person.id,
          action: "data_exchange",
          screen: "OBSERVATION",
          outcome: "500",
          lockMs: expect.any(Number),
          commitMs: expect.any(Number),
        });
      } finally {
        await db().execute(sql`drop trigger refuse_answer on people`);
        await db().execute(sql`drop function refuse_answer`);
        error.mockRestore();
      }
    });

    it("can't be made to fill the table by someone without a signature", async () => {
      const now = vi.spyOn(Date, "now");
      // Past whatever the other tests in this file left in the current minute.
      now.mockReturnValue(new Date("2040-01-01T00:00:00Z").getTime());
      try {
        for (let i = 0; i < 70; i++) await postRaw("{}", "sha256=00");
        expect(await traces()).toHaveLength(60);

        now.mockReturnValue(new Date("2040-01-01T00:01:00Z").getTime());
        await postRaw("{}", "sha256=00");
        expect(await traces()).toHaveLength(61);
      } finally {
        now.mockRestore();
      }
    });
  });

  describe("client error notifications", () => {
    const report = (token: string, error: unknown) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      return exchange({
        action: "data_exchange",
        screen: "OBSERVATION",
        flow_token: token,
        data: { error, error_message: "Ana Souza digitou algo" },
      }).finally(() => warn.mockRestore());
    };

    it("records only the error code, against the person", async () => {
      const { person } = await collectingEvent();
      await report(person.flowToken, "INVALID_SCREEN_TRANSITION");

      const rows = await traces();
      expect(rows).toMatchObject([
        { kind: "client_error", personId: person.id, screen: "OBSERVATION", outcome: "INVALID_SCREEN_TRANSITION" },
      ]);
      expect(JSON.stringify(rows)).not.toContain("Ana Souza");
    });

    it("refuses what doesn't look like an error code", async () => {
      const { person } = await collectingEvent();
      await report(person.flowToken, "Ana Souza digitou algo");
      expect(await traces()).toMatchObject([{ kind: "client_error", outcome: "invalid" }]);
    });
  });

  describe("timings", () => {
    /** Holds the Event's row for `ms` while `work` runs, and only then waits for it. */
    async function withEventLockedFor<T>(eventId: string, ms: number, work: () => Promise<T>): Promise<T> {
      let working: Promise<T> | undefined;
      await db().transaction(async (tx) => {
        await tx.select().from(events).where(eq(events.id, eventId)).for("update");
        working = work();
        await new Promise((resolve) => setTimeout(resolve, ms));
      });
      return working as Promise<T>;
    }

    it("separates waiting for the Event's lock from the rest", async () => {
      const { event, person } = await collectingEvent();
      await withEventLockedFor(event.id, 250, () => exchange({ action: "INIT", flow_token: person.flowToken }));

      const [trace] = await traces();
      expect(trace.lockMs).toBeGreaterThanOrEqual(150);
      expect(trace.totalMs).toBeGreaterThanOrEqual(trace.lockMs as number);
    });

    it("counts Postgres' COMMIT in the commit's time", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      // A deferred trigger runs inside COMMIT, after everything the request itself asked for.
      await db().execute(sql`
        create function slow_commit() returns trigger language plpgsql as
        $$ begin perform pg_sleep(0.25); return null; end $$
      `);
      await db().execute(sql`
        create constraint trigger slow_commit after update on people
        deferrable initially deferred for each row execute function slow_commit()
      `);
      try {
        await exchange(finalStep(person.flowToken, variations[0].id, priceRanges[0].id));
      } finally {
        await db().execute(sql`drop trigger slow_commit on people`);
        await db().execute(sql`drop function slow_commit`);
      }

      const [trace] = await traces();
      expect(trace.commitMs).toBeGreaterThanOrEqual(150);
      expect(trace.lockMs).toBeLessThan(150);
    });

    it("warns in one line over Meta's 1000 ms target, naming no one", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { event, person } = await collectingEvent();
      await exchange({ action: "INIT", flow_token: person.flowToken });
      expect(warn).not.toHaveBeenCalled();

      await withEventLockedFor(event.id, 1_100, () => exchange({ action: "INIT", flow_token: person.flowToken }));
      expect(warn).toHaveBeenCalledOnce();
      const line = warn.mock.calls[0].join(" ");
      expect(line).toMatch(/^\[flow\] slow request: \d+ms INIT null -> NAME$/);
      expect(line).not.toContain(person.flowToken);
      warn.mockRestore();
    });
  });

  describe("disconnects", () => {
    it("says when the client had gone by the time the response was ready", async () => {
      const { person } = await collectingEvent();
      const client = new AbortController();
      client.abort();
      await exchange({ action: "INIT", flow_token: person.flowToken }, client.signal);
      expect(await traces()).toMatchObject([{ clientDisconnected: true }]);
    });

    it("says when the client was still there", async () => {
      const { person } = await collectingEvent();
      await exchange({ action: "INIT", flow_token: person.flowToken });
      expect(await traces()).toMatchObject([{ clientDisconnected: false }]);
    });
  });

  describe("writing a trace", () => {
    it("doesn't hold up the response, and lands once the database lets it", async () => {
      const { person } = await collectingEvent();
      let opened: unknown;
      await db().transaction(async (tx) => {
        await tx.execute(sql`lock table flow_traces in access exclusive mode`);
        // Would hang here if the route awaited its trace, because the table is locked until this returns.
        opened = await (await exchange({ action: "INIT", flow_token: person.flowToken })).opened();
      });
      expect(opened).toMatchObject({ screen: "NAME" });
      expect(await traces()).toMatchObject([{ personId: person.id, outcome: "NAME" }]);
    });

    it("doesn't fail the response when it fails, and logs no query or parameter", async () => {
      const { person } = await collectingEvent();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await db().execute(sql`
        create function refuse_trace() returns trigger language plpgsql as
        $$ begin raise exception 'database is down'; end $$
      `);
      await db().execute(sql`create trigger refuse_trace before insert on flow_traces for each row execute function refuse_trace()`);
      try {
        const { response, opened } = await exchange({ action: "INIT", flow_token: person.flowToken });
        expect(response.status).toBe(200);
        expect(await opened()).toMatchObject({ screen: "NAME" });
        await flowTracesSettled();

        const logged = error.mock.calls.flat().map(String).join(" ");
        expect(logged).toContain("P0001");
        expect(logged).not.toContain(person.flowToken);
        expect(logged).not.toContain("insert into");
        expect(logged).not.toContain("params");
      } finally {
        await db().execute(sql`drop trigger refuse_trace on flow_traces`);
        await db().execute(sql`drop function refuse_trace`);
        error.mockRestore();
      }
    });
  });

  it("stores nothing personal about a whole form", async () => {
    const { event, person, variations, priceRanges } = await collectingEvent();
    const token = person.flowToken;
    await exchange({ action: "INIT", flow_token: token });
    await exchange({ action: "data_exchange", screen: "NAME", flow_token: token, data: { name: "Ana Souza" } });
    await exchange(finalStep(token, variations[0].id, priceRanges[0].id));

    const stored = JSON.stringify(await traces());
    for (const secret of [
      "Ana Souza",
      "Alergia a amendoim",
      token,
      person.phone,
      event.name,
      variations[0].label,
      variations[0].id,
      priceRanges[0].label,
      priceRanges[0].id,
    ]) {
      expect(stored).not.toContain(secret);
    }
  });

  it("goes away with the person", async () => {
    const { person } = await collectingEvent();
    await exchange({ action: "INIT", flow_token: person.flowToken });
    await flowTracesSettled();

    await db().delete(people).where(eq(people.id, person.id));
    expect(await traces()).toEqual([]);
  });

  describe("from the webhook", () => {
    const webhook = (body: object) => {
      const raw = JSON.stringify(body);
      return postWebhook(
        new NextRequest("http://localhost/api/whatsapp/webhook", {
          method: "POST",
          body: raw,
          headers: { "x-hub-signature-256": sign(raw, SECRET) },
        }),
      );
    };

    describe("nfm_reply", () => {
      const reply = (responseJson: string, phoneNumberId = "ours") => ({
        entry: [
          {
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: phoneNumberId },
                  contacts: [{ wa_id: "5548999990001", profile: { name: "Aninha" } }],
                  messages: [
                    {
                      id: "wamid.reply",
                      from: "5548999990001",
                      type: "interactive",
                      interactive: { type: "nfm_reply", nfm_reply: { response_json: responseJson } },
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const replyFor = (token: string) => reply(JSON.stringify({ flow_token: token }));
      let error: ReturnType<typeof vi.spyOn>;

      // Acknowledging a reply tries Graph, which is deliberately unreachable here.
      beforeEach(() => {
        error = vi.spyOn(console, "error").mockImplementation(() => {});
      });
      afterEach(() => error.mockRestore());

      it("closes a person's timeline, naming no one", async () => {
        const { person, variations, priceRanges } = await collectingEvent();
        await exchange({ action: "INIT", flow_token: person.flowToken });
        await exchange(finalStep(person.flowToken, variations[0].id, priceRanges[0].id));
        await webhook(replyFor(person.flowToken));

        const rows = await traces();
        expect(rows.map(({ kind, action, personId }) => [kind, action, personId])).toEqual([
          ["request", "INIT", person.id],
          ["request", "data_exchange", person.id],
          ["reply", "nfm_reply", person.id],
        ]);
        const stored = JSON.stringify(rows);
        for (const secret of ["Aninha", "5548999990001", person.flowToken]) expect(stored).not.toContain(secret);
      });

      it("records every arrival, because Meta replays them", async () => {
        const { person } = await collectingEvent();
        await webhook(replyFor(person.flowToken));
        await webhook(replyFor(person.flowToken));
        expect(await traces()).toHaveLength(2);
      });

      it("records a reply it can't tie to anyone without a person", async () => {
        await webhook(replyFor("flows-builder-1234"));
        await webhook(reply("not json"));
        expect(await traces()).toMatchObject([
          { kind: "reply", personId: null },
          { kind: "reply", personId: null },
        ]);
      });

      it("ignores a reply for another phone number on the WABA", async () => {
        const { person } = await collectingEvent();
        await webhook(reply(JSON.stringify({ flow_token: person.flowToken }), "someone-else"));
        expect(await traces()).toEqual([]);
      });
    });

    describe("Meta's alerts on the flows field", () => {
      /** The envelope and values from Meta's guide, with `message` as the free text it documents. */
      const flowsEvent = (value: object) => ({
        object: "whatsapp_business_account",
        entry: [{ id: "000000000000000", time: 1684969340, changes: [{ field: "flows", value }] }],
      });
      const alert = (value: object) => flowsEvent({ flow_id: "our-flow", message: "Ana Souza saw this message", ...value });

      it.each([
        [
          "ENDPOINT_LATENCY",
          { p90_latency: 8000, p50_latency: 500, requests_count: 34, threshold: 7000, alert_state: "ACTIVATED" },
          "ACTIVATED",
          { p90_latency: 8000, p50_latency: 500, requests_count: 34, threshold: 7000 },
        ],
        [
          "ENDPOINT_ERROR_RATE",
          {
            error_rate: 14.28,
            threshold: 10,
            alert_state: "ACTIVATED",
            errors: [{ error_type: "TIMEOUT", error_rate: 14.28, error_count: 3 }],
          },
          "ACTIVATED",
          { error_rate: 14.28, threshold: 10, errors: [{ error_type: "TIMEOUT", error_rate: 14.28, error_count: 3 }] },
        ],
        [
          "ENDPOINT_AVAILABILITY",
          { availability: 75, threshold: 90, alert_state: "DEACTIVATED" },
          "DEACTIVATED",
          { availability: 75, threshold: 90 },
        ],
        [
          "CLIENT_ERROR_RATE",
          {
            error_rate: 14.28,
            threshold: 10,
            alert_state: "ACTIVATED",
            errors: [{ error_type: "INVALID_SCREEN_TRANSITION", error_rate: 14.28, error_count: 1 }],
          },
          "ACTIVATED",
          { error_rate: 14.28, threshold: 10, errors: [{ error_type: "INVALID_SCREEN_TRANSITION", error_rate: 14.28, error_count: 1 }] },
        ],
      ])("records %s with its numbers and its state", async (event, fields, outcome, metrics) => {
        const response = await webhook(alert({ event, ...fields }));
        expect(response.status).toBe(200);

        const rows = await traces();
        expect(rows).toMatchObject([{ kind: "meta_alert", personId: null, action: event, outcome }]);
        expect(rows[0].metrics).toEqual(metrics);
        expect(JSON.stringify(rows)).not.toContain("Ana Souza");
      });

      it("records a Flow status change, which is how a throttled or blocked Flow would show up", async () => {
        await webhook(alert({ event: "FLOW_STATUS_CHANGE", old_status: "PUBLISHED", new_status: "THROTTLED" }));
        expect(await traces()).toMatchObject([{ kind: "meta_alert", action: "FLOW_STATUS_CHANGE", outcome: "THROTTLED" }]);
      });

      it("stores metrics the timeline's SQL can read", async () => {
        await webhook(alert({ event: "ENDPOINT_LATENCY", p90_latency: 8000 }));
        await flowTracesSettled();
        const [row] = await db().execute<{ p90: string }>(sql`select metrics->>'p90_latency' as p90 from flow_traces`);
        expect(row.p90).toBe("8000");
      });

      it("ignores another Flow on the WABA", async () => {
        await webhook(flowsEvent({ event: "ENDPOINT_LATENCY", flow_id: "a-draft", p90_latency: 8000 }));
        expect(await traces()).toEqual([]);
      });

      it("keeps the alert when one of its fields isn't what the docs show", async () => {
        await webhook(alert({ event: "ENDPOINT_LATENCY", p90_latency: "Ana Souza", p50_latency: 500, alert_state: "ACTIVATED" }));
        const rows = await traces();
        expect(rows).toMatchObject([{ action: "ENDPOINT_LATENCY", outcome: "ACTIVATED" }]);
        expect(rows[0].metrics).toEqual({ p50_latency: 500 });
      });

      it("acknowledges an event it can't read, so Meta doesn't retry it, and records nothing", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        expect((await webhook(flowsEvent({ something: "else" }))).status).toBe(200);
        expect(await traces()).toEqual([]);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
      });
    });
  });
});
