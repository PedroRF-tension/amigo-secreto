import { count, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { applyFlowCommit, lockFlowState } from "../src/domain/answers";
import { closeEvent, reopenEvent } from "../src/domain/close";
import { handleFlowRequest } from "../src/whatsapp/flow/handle-request";
import { flowStep } from "../src/whatsapp/flow/step";
import { resetDatabase } from "./helpers/db";
import { addPerson, collectingEvent, readPerson, setStage } from "./helpers/flow-fixture";

const { events, people, variationVotes } = schema;

const init = (token: string) => handleFlowRequest({ action: "INIT", flow_token: token });

const finalSubmit = (token: string, variationIds: string[], priceRangeId: string, observation = "Sem glúten") =>
  handleFlowRequest({
    action: "data_exchange",
    screen: "OBSERVATION",
    flow_token: token,
    data: { name: "Ana Souza", ticks: variationIds, price_range: priceRangeId, observation },
  });

/** Waits until a query in this database is blocked on a lock, which proves the two sides really overlap. */
async function untilSomeoneWaitsForALock() {
  await vi.waitFor(
    async () => {
      const [row] = await db().execute<{ waiting: number }>(
        sql`select count(*)::int as waiting from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'`,
      );
      expect(row.waiting).toBeGreaterThan(0);
    },
    { timeout: 5_000, interval: 20 },
  );
}

describe("the Flow endpoint against Postgres", () => {
  beforeEach(resetDatabase);

  describe("opening", () => {
    it("the first INIT sets opened and later ones keep that moment", async () => {
      const { person } = await collectingEvent();
      expect(person.openedAt).toBeNull();

      await init(person.flowToken);
      const first = await readPerson(person.id);
      expect(first.openedAt).toBeInstanceOf(Date);
      expect(first.answerStatus).toBe("none");

      await handleFlowRequest({ action: "INIT", flow_token: person.flowToken }, new Date("2030-01-01T00:00:00Z"));
      expect((await readPerson(person.id)).openedAt).toEqual(first.openedAt);
    });

    it("an unknown token, such as builder preview, changes nothing", async () => {
      const { person } = await collectingEvent();
      const response = await init("flows-builder-1234");
      expect(response).toMatchObject({ screen: "ENTRY_NOTICE" });

      const submitted = await handleFlowRequest({
        action: "data_exchange",
        screen: "OBSERVATION",
        flow_token: "flows-builder-1234",
        data: { name: "Prévia", ticks: [], price_range: "" },
      });
      expect(submitted).toMatchObject({ screen: "NOTICE" });
      expect((await readPerson(person.id)).openedAt).toBeNull();
      expect((await readPerson(person.id)).answerStatus).toBe("none");
    });

    it("answers the health check without a token or a database row", async () => {
      expect(await handleFlowRequest({ action: "ping" })).toEqual({ data: { status: "active" } });
    });

    it("acknowledges an error notification without changing anything", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { person } = await collectingEvent();
      const response = await handleFlowRequest({
        action: "INIT",
        flow_token: person.flowToken,
        data: { error: "payload-schema-error", error_message: "Ana Souza" },
      });
      expect(response).toEqual({ data: { acknowledged: true } });
      expect((await readPerson(person.id)).openedAt).toBeNull();
      expect(warn.mock.calls.flat().join(" ")).toContain("payload-schema-error");
      expect(warn.mock.calls.flat().join(" ")).not.toContain("Ana Souza");
      warn.mockRestore();
    });
  });

  describe("the Answer", () => {
    it("commits name, votes, Price Range and observation in the final data_exchange", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const response = await finalSubmit(person.flowToken, [variations[0].id, variations[1].id], priceRanges[1].id);
      expect(response).toEqual({
        screen: "SUCCESS",
        data: { extension_message_response: { params: { flow_token: person.flowToken } } },
      });

      const saved = await readPerson(person.id);
      expect(saved).toMatchObject({
        answerStatus: "participating",
        fullName: "Ana Souza",
        observation: "Sem glúten",
        priceVoteId: priceRanges[1].id,
      });
      expect(saved.answeredAt).toBeInstanceOf(Date);
      expect(saved.votes).toEqual([variations[0].id, variations[1].id].sort());
    });

    it("an Answer implies opened, even if WhatsApp never sent INIT", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      expect((await readPerson(person.id)).openedAt).toBeInstanceOf(Date);
    });

    it("doesn't commit before the final step", async () => {
      const { person, variations } = await collectingEvent();
      await handleFlowRequest({
        action: "data_exchange",
        screen: "VARIATIONS",
        flow_token: person.flowToken,
        data: { name: "Ana", ticks: [variations[0].id] },
      });
      expect(await readPerson(person.id)).toMatchObject({ answerStatus: "none", fullName: null, votes: [] });
    });

    it("the first submission is final", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id, "primeira");
      const first = await readPerson(person.id);

      const second = await finalSubmit(person.flowToken, [variations[1].id], priceRanges[1].id, "segunda");
      expect(second).toEqual({
        screen: "SUCCESS",
        data: { extension_message_response: { params: { flow_token: person.flowToken } } },
      });
      expect(await readPerson(person.id)).toEqual(first);
    });

    it("two submissions at once count only once", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      const responses = await Promise.all([
        finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id, "A"),
        finalSubmit(person.flowToken, [variations[1].id], priceRanges[1].id, "B"),
      ]);
      const screens = responses.map((r) => ("screen" in r ? r.screen : "")).sort();
      expect(screens).toEqual(["SUCCESS", "SUCCESS"]);

      const saved = await readPerson(person.id);
      expect(saved.votes).toHaveLength(1);
      expect(saved.observation === "A" ? variations[0].id : variations[1].id).toBe(saved.votes[0]);
    });

    it("records the only Price Range when PRICE_RANGE was skipped", async () => {
      const { person, variations, priceRanges } = await collectingEvent({ priceRanges: 1 });
      const next = await handleFlowRequest({
        action: "data_exchange",
        screen: "VARIATIONS",
        flow_token: person.flowToken,
        data: { name: "Ana", ticks: [variations[0].id] },
      });
      expect(next).toMatchObject({ screen: "OBSERVATION", data: { price_range: priceRanges[0].id } });

      await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      expect((await readPerson(person.id)).priceVoteId).toBe(priceRanges[0].id);
    });

    it("keeps other People and other Events out of it", async () => {
      const { event, person, variations, priceRanges } = await collectingEvent();
      const neighbour = await addPerson(event.id);
      const other = await collectingEvent();

      await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      expect((await readPerson(neighbour.id)).answerStatus).toBe("none");
      expect((await readPerson(other.person.id)).answerStatus).toBe("none");
    });

    it("refuses Variations from another Event", async () => {
      const { person, priceRanges } = await collectingEvent();
      const other = await collectingEvent();
      const response = await finalSubmit(person.flowToken, [other.variations[0].id], priceRanges[0].id);
      expect(response).toMatchObject({ screen: "NOTICE" });
      expect(await readPerson(person.id)).toMatchObject({ answerStatus: "none", votes: [] });
    });
  });

  describe("state is rechecked at every step, because INIT may not refire", () => {
    it("a form closed mid-walk refuses the final step, and reopening lets it through without INIT", async () => {
      const { event, person, variations, priceRanges } = await collectingEvent();
      await init(person.flowToken);

      await setStage(event.id, "closed");
      const whileClosed = await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      expect(whileClosed).toMatchObject({ screen: "NOTICE", data: { title: "Respostas encerradas" } });
      expect((await readPerson(person.id)).answerStatus).toBe("none");

      await setStage(event.id, "collecting");
      const reopened = await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      expect(reopened).toMatchObject({ screen: "SUCCESS" });
      expect((await readPerson(person.id)).answerStatus).toBe("participating");
    });

    it("someone excluded mid-walk commits nothing, and undoing it lets them answer", async () => {
      const { person, variations, priceRanges } = await collectingEvent();
      await db().update(people).set({ override: "exclude" }).where(eq(people.id, person.id));
      expect(await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id)).toMatchObject({ screen: "NOTICE" });
      expect((await readPerson(person.id)).answerStatus).toBe("none");

      await db().update(people).set({ override: null }).where(eq(people.id, person.id));
      expect(await finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id)).toMatchObject({ screen: "SUCCESS" });
    });
  });

  describe("a submit racing a close", () => {
    it("a close holding the Event row wins: the submit waits, then sees it closed", async () => {
      const { event, person, variations, priceRanges } = await collectingEvent();

      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      let holding = () => {};
      const closeHoldsTheLock = new Promise<void>((resolve) => (holding = resolve));
      const close = db().transaction(async (tx) => {
        await tx.update(events).set({ stage: "closed" }).where(eq(events.id, event.id));
        holding();
        await gate;
      });
      await closeHoldsTheLock;

      const submit = finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id);
      await untilSomeoneWaitsForALock();
      expect((await readPerson(person.id)).answerStatus).toBe("none");

      release();
      await close;
      expect(await submit).toMatchObject({ screen: "NOTICE", data: { title: "Respostas encerradas" } });
      expect(await readPerson(person.id)).toMatchObject({ answerStatus: "none", votes: [], fullName: null });
    });

    it("a submit holding the Event row wins: the close waits, then sees the Answer", async () => {
      const { event, person, variations, priceRanges } = await collectingEvent();

      let release = () => {};
      const gate = new Promise<void>((resolve) => (release = resolve));
      let holding = () => {};
      const submitHoldsTheLock = new Promise<void>((resolve) => (holding = resolve));
      const submit = db().transaction(async (tx) => {
        const locked = await lockFlowState(tx, person.flowToken);
        const { commit } = flowStep(locked!.state, "data_exchange", {
          screen: "OBSERVATION",
          flow_token: person.flowToken,
          data: { name: "Ana", ticks: [variations[0].id], price_range: priceRanges[0].id },
        });
        await applyFlowCommit(tx, locked!.personId, commit!, new Date());
        holding();
        await gate;
      });
      await submitHoldsTheLock;

      const close = db().transaction(async (tx) => {
        await tx.update(events).set({ stage: "closed" }).where(eq(events.id, event.id));
        const [row] = await tx
          .select({ answered: count() })
          .from(people)
          .where(eq(people.answerStatus, "participating"));
        return row.answered;
      });
      await untilSomeoneWaitsForALock();

      release();
      await submit;
      expect(await close).toBe(1);
    });

    it("settles against the real close and reopen, whichever gets the row first", async () => {
      const { event, variations, priceRanges } = await collectingEvent();

      for (let round = 0; round < 15; round += 1) {
        const person = await addPerson(event.id);
        const delay = Math.random() * 6;
        const [response, closed] = await Promise.all([
          finalSubmit(person.flowToken, [variations[0].id], priceRanges[0].id),
          new Promise((resolve) => setTimeout(resolve, delay)).then(() => closeEvent(event.id)),
        ]);
        expect(closed).toEqual({ ok: true });

        const saved = await readPerson(person.id);
        const accepted = "screen" in response && response.screen === "SUCCESS";
        expect(saved.answerStatus).toBe(accepted ? "participating" : "none");
        if (!accepted) expect(response).toMatchObject({ data: { title: "Respostas encerradas" } });

        expect(await reopenEvent(event.id, { deadlineAt: null })).toEqual({ ok: true });
      }
    });

    it("never lets an Answer in after the close saw the count, however they interleave", async () => {
      const { event, variations, priceRanges } = await collectingEvent();
      const crew = await Promise.all(Array.from({ length: 6 }, () => addPerson(event.id)));

      for (let round = 0; round < 15; round += 1) {
        await setStage(event.id, "collecting");
        await db()
          .update(people)
          .set({ answerStatus: "none", answeredAt: null })
          .where(eq(people.eventId, event.id));
        await db().delete(variationVotes);

        const delay = Math.random() * 6;
        const [responses, answeredAtClose] = await Promise.all([
          Promise.all(crew.map((p) => finalSubmit(p.flowToken, [variations[0].id], priceRanges[0].id))),
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, delay));
            return db().transaction(async (tx) => {
              await tx.update(events).set({ stage: "closed" }).where(eq(events.id, event.id));
              const [row] = await tx
                .select({ answered: count() })
                .from(people)
                .where(eq(people.answerStatus, "participating"));
              return row.answered;
            });
          })(),
        ]);

        const accepted = responses.filter((r) => "screen" in r && r.screen === "SUCCESS").length;
        const [final] = await db()
          .select({ answered: count() })
          .from(people)
          .where(eq(people.answerStatus, "participating"));
        expect(final.answered).toBe(answeredAtClose);
        expect(accepted).toBe(answeredAtClose);
      }
    });
  });
});
