import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { adjustDraw, repairChain } from "../src/domain/draw/repair-chain";
import { announceStarter, drawStarter } from "../src/domain/draw/starter";
import {
  countUpdates,
  listResults,
  resendFailedUpdates,
  resendResult,
} from "../src/domain/draw/results";
import { drawEvent } from "../src/domain/draw/run";
import { correctPersonName } from "../src/domain/people/edit";
import { getBoss } from "../src/jobs/boss";
import { OUTBOX_QUEUE, startOutboxWorker } from "../src/jobs/outbox";
import { runTick } from "../src/jobs/tick";
import { sendOutboxMessage } from "../src/whatsapp/outbox-worker";
import { renderTemplate, type TemplateMessage } from "../src/whatsapp/templates";
import { resetDatabase } from "./helpers/db";
import { addOptions, answered, chainOf, closedEvent, outboxOf } from "./helpers/draw-fixtures";
import { createEvent, reloadEvent } from "./helpers/event-fixtures";
import { stubWhatsappEnv } from "./helpers/whatsapp";
import { startWhatsappStack } from "./helpers/whatsapp-stack";

const { outboxMessages, people } = schema;

/** Spaced past the 6 s the worker keeps between two messages to one phone, without really waiting. */
let clock = new Date("2026-12-20T12:00:00Z").getTime();
const nextSendTime = () => new Date((clock += 10_000));

/** Results, notices and Updates through the real builders, worker, simulator and webhook route. */
/** What a Result reads, as the person sees it. */
function resultText(event: string, target: string, observation: string): string {
  return (
    `*Resultado do sorteio*\n\n✅ O sorteio do amigo secreto *${event}* foi realizado. Este resultado é individual.\n\n` +
    `🎁 Você tirou: *${target}*\n🎯 Modalidade: *Inimigo Secreto*\n💵 Faixa de preço: *R$ 50 a R$ 100*\n📝 Observação: _${observation}_\n\n` +
    `🤫 _Guarde segredo até a troca de presentes._\n\nMensagem automática do amigo secreto`
  );
}

describe("delivering the draw through the Graph simulator", () => {
  let stack: Awaited<ReturnType<typeof startWhatsappStack>>;

  beforeAll(async () => {
    stack = await startWhatsappStack();
  });
  afterAll(async () => {
    await stack.stop();
    const boss = globalThis.__amigoBoss;
    globalThis.__amigoBoss = undefined;
    if (boss) await (await boss).stop({ graceful: false });
  });
  beforeEach(async () => {
    await resetDatabase();
    stack.simulator.reset();
    stubWhatsappEnv({ graphBaseUrl: stack.graphBaseUrl });
  });
  afterEach(() => vi.unstubAllEnvs());

  async function sendRow(id: string) {
    const outcome = await sendOutboxMessage(id, nextSendTime());
    await stack.simulator.settled();
    return outcome;
  }

  async function sendAllQueued(eventId: string) {
    const queued = await db()
      .select({ id: outboxMessages.id })
      .from(outboxMessages)
      .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.state, "queued")));
    for (const { id } of queued) await sendRow(id);
  }

  /** What a person actually read on their phone, in order. */
  const inboxOf = (phone: string) =>
    stack.simulator.sends
      .filter((send) => send.to === phone && send.wamid)
      .map((send) => renderTemplate(send.template as TemplateMessage));

  async function drawn(values: Parameters<typeof closedEvent>[0] = {}) {
    const fixture = await closedEvent({ name: "Natal da firma", ...values });
    const result = await drawEvent(fixture.event.id);
    if (!result.ok) throw new Error(result.code);
    const chain = await chainOf(fixture.event.id);
    const crew = [fixture.ana, fixture.bruno, fixture.carla, fixture.forced];
    const person = (id: string) => crew.find((candidate) => candidate.id === id) as (typeof crew)[number];
    return {
      ...fixture,
      crew,
      chain,
      person,
      giverOf: (id: string) => person(chain.find((pair) => pair.receiverId === id)?.giverId as string),
      receiverOf: (id: string) => person(chain.find((pair) => pair.giverId === id)?.receiverId as string),
    };
  }

  const nameOf = (person: { fullName: string | null; nameOverride: string | null }) =>
    (person.nameOverride ?? person.fullName) as string;
  const OBSERVATIONS: Record<string, string> = {
    Ana: "Alergia a amendoim",
    Bruno: "Sem observações",
    Carla: "Não como glúten",
    Incluída: "Sem observações",
  };

  describe("Results", () => {
    it("tells each giver their own target, the frozen choices and that target's observation", async () => {
      const { event, crew, receiverOf } = await drawn();

      await sendAllQueued(event.id);

      for (const person of crew) {
        const target = nameOf(receiverOf(person.id));
        expect(inboxOf(person.phone)).toEqual([
          resultText("Natal da firma", target, OBSERVATIONS[target]),
        ]);
      }
    });

    it("passes every send through the simulator's template checks", async () => {
      const { event } = await drawn();

      await sendAllQueued(event.id);

      expect(stack.simulator.sends.length).toBeGreaterThan(0);
      expect(stack.simulator.sends.every((send) => send.refused === null)).toBe(true);
      expect(stack.simulator.webhookResponses.every((status) => status === 200)).toBe(true);
    });

    it("reads a name corrected while the Result waited in the queue", async () => {
      const { event, ana, giverOf } = await drawn();

      await correctPersonName(event.id, ana.id, "Ana Maria");
      await sendAllQueued(event.id);

      expect(inboxOf(giverOf(ana.id).phone)[0]).toContain("Você tirou: *Ana Maria*");
    });

    it("cleans up line breaks an observation can hold", async () => {
      const event = await createEvent({ stage: "closed", closeReason: "manual", closedAt: new Date() });
      const { inimigo, middle } = await addOptions(event.id);
      const ana = await answered(event.id, [inimigo], middle, "Ana", "Alergia\na\n\namendoim");
      const bruno = await answered(event.id, [inimigo], middle, "Bruno");
      await drawEvent(event.id);

      await sendAllQueued(event.id);

      expect(inboxOf(bruno.phone)[0]).toContain("Observação: _Alergia a amendoim_");
      expect(stack.simulator.sends.every((send) => send.refused === null)).toBe(true);
      expect(inboxOf(ana.phone)[0]).toContain("Observação: _Sem observações_");
    });
  });

  describe("Left-out notices", () => {
    it("tells them the winning Variation, and no one else's business", async () => {
      const { event, leftOut } = await drawn();

      await sendAllQueued(event.id);

      expect(inboxOf(leftOut.phone)).toEqual([
        "*Aviso do sorteio*\n\n✅ O sorteio do amigo secreto *Natal da firma* foi realizado.\n\n🎯 Modalidade escolhida: *Inimigo Secreto*\n\nℹ️ _Você não marcou essa modalidade, por isso não participa desta rodada._\n\nMensagem automática do amigo secreto",
      ]);
    });

    it("messages nobody who never answered or was excluded", async () => {
      const { event, silent, excluded } = await drawn();

      await sendAllQueued(event.id);

      for (const person of [silent, excluded]) expect(inboxOf(person.phone)).toEqual([]);
    });
  });

  describe("Updates after a chain repair", () => {
    it("sends only the giver one message, with the new target", async () => {
      const { event, crew, carla, giverOf, receiverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);
      const target = nameOf(receiverOf(carla.id));
      const sendsBefore = stack.simulator.sends.length;

      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      expect(stack.simulator.sends).toHaveLength(sendsBefore + 1);
      expect(inboxOf(giver.phone)).toHaveLength(2);
      expect(inboxOf(giver.phone)[1]).toBe(
        resultText("Natal da firma (atualizado)", target, OBSERVATIONS[target]),
      );
      const update = stack.simulator.sends.at(-1);
      expect(update?.refused).toBeNull();
      expect(update?.template).toMatchObject({ name: "amigo_secreto_resultado_r5" });
      for (const person of crew.filter((candidate) => candidate.id !== giver.id)) {
        expect(inboxOf(person.phone)).toHaveLength(1);
      }
    });

    it("reads the target at send time: an Update still queued follows a second repair", async () => {
      const { event, ana, chain } = await drawn();
      await sendAllQueued(event.id);
      const receiverOf = (id: string) => chain.find((pair) => pair.giverId === id)?.receiverId as string;
      // Removing Ana and then her target leaves Ana's giver with the target after that.
      const firstRemoved = ana.id;
      const secondRemoved = receiverOf(firstRemoved);
      const giver = chain.find((pair) => pair.receiverId === firstRemoved)?.giverId as string;

      await repairChain(event.id, firstRemoved);
      await repairChain(event.id, secondRemoved);
      await sendAllQueued(event.id);

      const [giverRow] = await db().select().from(people).where(eq(people.id, giver));
      const [expected] = await db()
        .select()
        .from(people)
        .where(eq(people.id, (await chainOf(event.id)).find((pair) => pair.giverId === giver)?.receiverId as string));
      const updates = inboxOf(giverRow.phone).slice(1);
      expect(updates).toHaveLength(2);
      for (const update of updates) {
        expect(update).toContain(`Você tirou: *${expected.nameOverride ?? expected.fullName}*`);
      }
    });

    it("a Result still queued at the repair reads the new target, never the removed person", async () => {
      const { event, carla, giverOf, receiverOf } = await drawn();
      const giver = giverOf(carla.id);
      const target = nameOf(receiverOf(carla.id));

      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      for (const message of inboxOf(giver.phone)) {
        expect(message).toContain(`tirou: *${target}*`);
        expect(message).not.toContain("tirou: *Carla*");
      }
    });

    it("drops what was still queued for the removed person, without sending it", async () => {
      const { event, carla } = await drawn();

      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      expect(inboxOf(carla.phone)).toEqual([]);
      const [row] = (await outboxOf(event.id, "result")).filter((message) => message.personId === carla.id);
      expect(row.state).toBe("failed");
      expect(row.errorDetail).toBe("not_needed");
    });

    it("drops an Update whose giver left before it went out", async () => {
      const { event, carla, giverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);

      await repairChain(event.id, carla.id);
      await repairChain(event.id, giver.id);
      await sendAllQueued(event.id);

      expect(inboxOf(giver.phone)).toHaveLength(1);
      expect(await countUpdates(event.id)).toMatchObject({ failed: 0 });
    });

    it("counts one Update per removal, so the total can't reveal who drew whom", async () => {
      // World A: the second person removed drew the first, so the first Update never goes out.
      const a = await drawn();
      await sendAllQueued(a.event.id);
      await repairChain(a.event.id, a.carla.id);
      await repairChain(a.event.id, a.giverOf(a.carla.id).id);
      await sendAllQueued(a.event.id);

      // World B: the second person removed has nothing to do with the first.
      const b = await drawn();
      await sendAllQueued(b.event.id);
      const unrelated = b.crew.find(
        (person) =>
          person.id !== b.carla.id &&
          person.id !== b.giverOf(b.carla.id).id &&
          person.id !== b.chain.find((pair) => pair.giverId === b.carla.id)?.receiverId,
      );
      await repairChain(b.event.id, b.carla.id);
      await repairChain(b.event.id, unrelated?.id as string);
      await sendAllQueued(b.event.id);

      expect(await countUpdates(a.event.id)).toEqual({ total: 2, failed: 0 });
      expect(await countUpdates(b.event.id)).toEqual(await countUpdates(a.event.id));
    });
  });

  describe("the Results area's data", () => {
    const statusOf = async (eventId: string, id: string) =>
      (await listResults(eventId)).find((row) => row.id === id)?.status;

    it("lists who got a Result or a notice, each with their delivery status, in the people's order", async () => {
      const { event, ana, bruno, carla, leftOut, forced } = await drawn();

      const queued = await listResults(event.id);
      expect(queued.map((row) => row.id)).toEqual([ana.id, bruno.id, carla.id, leftOut.id, forced.id]);
      expect(queued.every((row) => row.status.label === "Na fila")).toBe(true);
      expect(queued.find((row) => row.id === leftOut.id)?.kind).toBe("left_out");
      expect(queued.find((row) => row.id === ana.id)?.kind).toBe("result");

      await sendAllQueued(event.id);

      const sent = await listResults(event.id);
      expect(sent.every((row) => row.status.label === "Lido")).toBe(true);
    });

    it("leaves out who got nothing", async () => {
      const { event, silent, excluded } = await drawn();

      const listed = (await listResults(event.id)).map((row) => row.id);

      for (const person of [silent, excluded]) expect(listed).not.toContain(person.id);
    });

    it("shows a failed Result on that person's row, with a resend that goes out again", async () => {
      const { event, ana } = await drawn();
      stack.simulator.script("undeliverable_131026", { to: ana.phone });
      await sendAllQueued(event.id);
      expect(await statusOf(event.id, ana.id)).toMatchObject({ label: "Falhou", detail: "Não foi possível entregar" });

      expect(await resendResult(event.id, ana.id)).toEqual({ ok: true });
      expect(await statusOf(event.id, ana.id)).toMatchObject({ label: "Na fila" });

      await sendAllQueued(event.id);
      expect(await statusOf(event.id, ana.id)).toMatchObject({ label: "Lido" });
      expect(inboxOf(ana.phone)).toHaveLength(2);
    });

    it("a resent Result carries the current target, after a repair", async () => {
      const { event, carla, giverOf, receiverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);
      const target = nameOf(receiverOf(carla.id));
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      await resendResult(event.id, giver.id);
      await sendAllQueued(event.id);

      expect(inboxOf(giver.phone).at(-1)).toContain(`Você tirou: *${target}*`);
    });

    it("a resent Result stays a plain Result, without the update's mark", async () => {
      const { event, ana } = await drawn();
      await sendAllQueued(event.id);

      await resendResult(event.id, ana.id);
      await sendAllQueued(event.id);

      expect(inboxOf(ana.phone)[1]).toContain("amigo secreto *Natal da firma* foi realizado");
    });

    it("resends a Left-out notice as a notice", async () => {
      const { event, leftOut } = await drawn();
      await sendAllQueued(event.id);

      await resendResult(event.id, leftOut.id);
      await sendAllQueued(event.id);

      expect(inboxOf(leftOut.phone)).toHaveLength(2);
      expect(inboxOf(leftOut.phone)[1]).toContain("não participa desta rodada");
    });

    it("won't resend what's still queued", async () => {
      const { event, ana } = await drawn();

      expect((await resendResult(event.id, ana.id)).ok).toBe(false);
      expect((await listResults(event.id)).find((row) => row.id === ana.id)?.canResend).toBe(false);
      expect(await outboxOf(event.id, "result")).toHaveLength(4);
    });

    it("won't message someone who got nothing, even if asked directly", async () => {
      const { event, silent, excluded } = await drawn();

      for (const person of [silent, excluded]) {
        expect((await resendResult(event.id, person.id)).ok).toBe(false);
      }
      const rows = await db()
        .select()
        .from(outboxMessages)
        .where(inArray(outboxMessages.personId, [silent.id, excluded.id]));
      expect(rows).toEqual([]);
    });

    it("shows the removed person as out, with no resend", async () => {
      const { event, carla } = await drawn();
      await sendAllQueued(event.id);
      await repairChain(event.id, carla.id);

      const row = (await listResults(event.id)).find((candidate) => candidate.id === carla.id);

      expect(row?.status.label).toBe("Fora do sorteio");
      expect(row?.canResend).toBe(false);
      expect((await resendResult(event.id, carla.id)).ok).toBe(false);
    });

    it("refuses a resend before the draw", async () => {
      const { event, ana } = await closedEvent();

      expect((await resendResult(event.id, ana.id)).ok).toBe(false);
    });
  });

  describe("the anonymous count of Updates", () => {
    it("starts at nothing", async () => {
      const { event } = await drawn();

      expect(await countUpdates(event.id)).toEqual({ total: 0, failed: 0 });
    });

    it("counts Updates, and never hands back whose they are", async () => {
      const { event, carla } = await drawn();
      await sendAllQueued(event.id);
      await repairChain(event.id, carla.id);

      expect(await countUpdates(event.id)).toEqual({ total: 1, failed: 0 });
    });

    it("counts a failure the send refused outright", async () => {
      const { event, carla, giverOf } = await drawn();
      await sendAllQueued(event.id);
      stack.simulator.script("undeliverable_131026_refused", { to: giverOf(carla.id).phone });
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      expect(await countUpdates(event.id)).toEqual({ total: 1, failed: 1 });
    });

    it("counts a failure that only came later, by webhook", async () => {
      const { event, carla, giverOf } = await drawn();
      await sendAllQueued(event.id);
      stack.simulator.script("undeliverable_131026", { to: giverOf(carla.id).phone });
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      expect(await countUpdates(event.id)).toEqual({ total: 1, failed: 1 });
    });

    it("leaves the giver's row alone when their Update fails: only the count shows it", async () => {
      const { event, carla, giverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);
      const before = (await listResults(event.id)).find((row) => row.id === giver.id);
      stack.simulator.script("undeliverable_131026", { to: giver.phone });
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      expect((await listResults(event.id)).find((row) => row.id === giver.id)).toEqual(before);
    });

    it("resends what failed, whichever way it failed, and clears the count", async () => {
      const { event, ana, carla, chain, crew } = await drawn();
      await sendAllQueued(event.id);
      const phoneOfGiver = (id: string, links: typeof chain) =>
        crew.find((person) => person.id === links.find((pair) => pair.receiverId === id)?.giverId)?.phone as string;
      stack.simulator.script("undeliverable_131026", { to: phoneOfGiver(carla.id, chain) });
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);
      const links = await chainOf(event.id);
      const secondGiver = phoneOfGiver(ana.id, links);
      stack.simulator.script("undeliverable_131026_refused", { to: secondGiver });
      await repairChain(event.id, ana.id);
      await sendAllQueued(event.id);
      expect(await countUpdates(event.id)).toEqual({ total: 2, failed: 2 });

      expect(await resendFailedUpdates(event.id)).toEqual({ ok: true });
      expect(await countUpdates(event.id)).toEqual({ total: 2, failed: 0 });

      await sendAllQueued(event.id);
      expect(await countUpdates(event.id)).toEqual({ total: 2, failed: 0 });
    });

    it("only resends what failed: a delivered Update isn't sent twice", async () => {
      const { event, carla, giverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);
      expect(inboxOf(giver.phone)).toHaveLength(2);

      await resendFailedUpdates(event.id);
      await sendAllQueued(event.id);

      expect(inboxOf(giver.phone)).toHaveLength(2);
    });

    it("the resend carries the target as it is now", async () => {
      const { event, carla, giverOf, receiverOf } = await drawn();
      await sendAllQueued(event.id);
      const giver = giverOf(carla.id);
      const target = nameOf(receiverOf(carla.id));
      stack.simulator.script("undeliverable_131026", { to: giver.phone });
      await repairChain(event.id, carla.id);
      await sendAllQueued(event.id);

      await resendFailedUpdates(event.id);
      await sendAllQueued(event.id);

      expect(inboxOf(giver.phone).at(-1)).toContain(`Você tirou: *${target}*`);
    });

    it("refuses before the draw", async () => {
      const { event } = await closedEvent();

      expect((await resendFailedUpdates(event.id)).ok).toBe(false);
    });
  });

  describe("adjusting the draw and announcing who starts", () => {
    it("gives the absent person's giver the latecomer, and the latecomer the absent person's target", async () => {
      const { event, ana, leftOut, giverOf, receiverOf } = await drawn();
      const giver = giverOf(ana.id);
      const target = nameOf(receiverOf(ana.id));
      await sendAllQueued(event.id);
      stack.simulator.reset();

      await adjustDraw(event.id, { absentIds: [ana.id], joiningIds: [leftOut.id] });
      await sendAllQueued(event.id);

      expect(inboxOf(giver.phone)).toEqual([resultText("Natal da firma (atualizado)", "Fora", "Sem observações")]);
      expect(inboxOf(leftOut.phone)).toEqual([resultText("Natal da firma", target, OBSERVATIONS[target])]);
      expect(inboxOf(ana.phone)).toEqual([]);
      expect(stack.simulator.sends.every((send) => send.refused === null)).toBe(true);
    });

    it("tells everyone in the chain who starts, through the simulator's template checks", async () => {
      const { event, crew, leftOut } = await drawn();
      await sendAllQueued(event.id);
      stack.simulator.reset();

      await drawStarter(event.id, { rng: () => 0 });
      await announceStarter(event.id);
      await sendAllQueued(event.id);

      // The rng's 0 picks the first person in the chain, in the people's order.
      const starter = "Ana";
      for (const person of crew) {
        expect(inboxOf(person.phone)).toEqual([
          `*Início da revelação*\n\n🎁 No amigo secreto *Natal da firma*, quem começa a revelação é *${starter}*.\n\n` +
            "🔁 Quem começa revela quem tirou e entrega o presente. Quem recebe continua, até a roda fechar.\n\n" +
            "_Aguarde a sua vez._\n\nMensagem automática do amigo secreto",
        ]);
      }
      expect(inboxOf(leftOut.phone)).toEqual([]);
      expect(stack.simulator.sends.every((send) => send.refused === null)).toBe(true);
    });

    it("drops a queued announcement whose starter left before it went out", async () => {
      const { event, crew } = await drawn();
      await sendAllQueued(event.id);
      stack.simulator.reset();
      await drawStarter(event.id, { rng: () => 0 });
      await announceStarter(event.id);

      await adjustDraw(event.id, { absentIds: [(await reloadEvent(event.id)).starterPersonId as string], joiningIds: [] });
      await sendAllQueued(event.id);

      for (const person of crew) expect(inboxOf(person.phone).filter((text) => text.includes("Início"))).toEqual([]);
    });
  });

  describe("the whole path on the real queue", () => {
    beforeAll(async () => {
      await startOutboxWorker(await getBoss());
    });
    afterEach(async () => {
      await (await getBoss()).deleteAllJobs(OUTBOX_QUEUE);
    });

    it("a tick closes on the deadline, auto-draws and delivers everyone's message", async () => {
      const past = new Date(Date.now() - 60_000);
      const { event, leftOut } = await closedEvent({ stage: "collecting", deadlineAt: past, autoDraw: true });

      await runTick(new Date());

      expect((await reloadEvent(event.id)).stage).toBe("drawn");
      await vi.waitFor(
        async () => {
          const rows = await listResults(event.id);
          expect(rows.map((row) => row.status.label)).toEqual(rows.map(() => "Lido"));
        },
        { timeout: 15_000, interval: 200 },
      );
      expect(inboxOf(leftOut.phone)).toHaveLength(1);
    });
  });
});
