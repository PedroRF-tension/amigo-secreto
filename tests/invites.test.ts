import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db";
import { remindPending, resendInvites, sendForm } from "../src/domain/invites";
import { queueMessage } from "../src/domain/outbox";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent, stubWhatsappEnv } from "./helpers/whatsapp";

const { events, outboxMessages } = schema;

const invitesOf = (eventId: string) => db().select().from(outboxMessages).where(eq(outboxMessages.eventId, eventId));

describe("invite commands", () => {
  beforeEach(async () => {
    await resetDatabase();
    stubWhatsappEnv({ graphBaseUrl: "http://unused.invalid" });
  });
  afterEach(() => vi.unstubAllEnvs());

  describe("sendForm", () => {
    it("moves the Event to collecting and queues one invite per person", async () => {
      const event = await createEvent();
      const ana = await addPerson(event.id);
      const bruno = await addPerson(event.id);

      const result = await sendForm(event.id);

      expect(result.ok).toBe(true);
      const [after] = await db().select().from(events).where(eq(events.id, event.id));
      expect(after.stage).toBe("collecting");
      expect(after.invitesSentAt).not.toBeNull();
      const invites = await invitesOf(event.id);
      expect(invites.map((invite) => invite.personId).sort()).toEqual([ana.id, bruno.id].sort());
      expect(invites.every((invite) => invite.kind === "invite" && invite.state === "queued")).toBe(true);
      expect(result.ok && [...result.outboxIds].sort()).toEqual(invites.map((invite) => invite.id).sort());
    });

    it("gives each person their own unguessable token", async () => {
      const event = await createEvent();
      const ana = await addPerson(event.id);
      const bruno = await addPerson(event.id);
      expect(ana.flowToken).not.toBe(bruno.flowToken);
      expect(ana.flowToken.length).toBeGreaterThanOrEqual(43);
    });

    it("refuses fewer than 2 people", async () => {
      const event = await createEvent();
      await addPerson(event.id);

      expect(await sendForm(event.id)).toEqual({ ok: false, reason: "too_few_people" });
      const [after] = await db().select().from(events).where(eq(events.id, event.id));
      expect(after.stage).toBe("draft");
      expect(await invitesOf(event.id)).toHaveLength(0);
    });

    it("refuses a deadline that has passed, which the sweep would close right after inviting everyone", async () => {
      const now = new Date("2026-12-20T12:00:00Z");
      const event = await createEvent({ deadlineAt: now });
      await addPerson(event.id);
      await addPerson(event.id);

      expect(await sendForm(event.id, now)).toEqual({ ok: false, reason: "deadline_passed" });
      const [after] = await db().select().from(events).where(eq(events.id, event.id));
      expect(after.stage).toBe("draft");
      expect(after.invitesSentAt).toBeNull();
      expect(await invitesOf(event.id)).toHaveLength(0);
    });

    it("sends with a deadline still ahead", async () => {
      const now = new Date("2026-12-20T12:00:00Z");
      const event = await createEvent({ deadlineAt: new Date(now.getTime() + 60_000) });
      await addPerson(event.id);
      await addPerson(event.id);

      expect((await sendForm(event.id, now)).ok).toBe(true);
    });

    it("refuses an Event that already left draft", async () => {
      const event = await createEvent({ stage: "collecting" });
      await addPerson(event.id);
      await addPerson(event.id);
      expect(await sendForm(event.id)).toEqual({ ok: false, reason: "wrong_stage" });
    });

    it("refuses an Event that doesn't exist", async () => {
      expect(await sendForm("00000000-0000-4000-8000-000000000000")).toEqual({ ok: false, reason: "not_found" });
    });

    it("blocks sending when WhatsApp isn't configured", async () => {
      vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
      const event = await createEvent();
      await addPerson(event.id);
      await addPerson(event.id);

      expect(await sendForm(event.id)).toEqual({ ok: false, reason: "whatsapp_not_configured" });
      const [after] = await db().select().from(events).where(eq(events.id, event.id));
      expect(after.stage).toBe("draft");
    });

    it("invites only once when pressed twice at the same time", async () => {
      const event = await createEvent();
      await addPerson(event.id);
      await addPerson(event.id);

      const results = await Promise.all([sendForm(event.id), sendForm(event.id)]);

      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(await invitesOf(event.id)).toHaveLength(2);
    });

    it("commits the stage change and the outbox rows together", async () => {
      const event = await createEvent();
      await addPerson(event.id);
      await addPerson(event.id);
      await db().execute(sql`
        create function refuse_outbox() returns trigger language plpgsql as
        $$ begin raise exception 'outbox is down'; end $$
      `);
      await db().execute(sql`
        create trigger refuse_outbox before insert on outbox_messages
        for each row execute function refuse_outbox()
      `);

      try {
        await expect(sendForm(event.id)).rejects.toThrow();
      } finally {
        await db().execute(sql`drop trigger refuse_outbox on outbox_messages`);
        await db().execute(sql`drop function refuse_outbox`);
      }

      const [after] = await db().select().from(events).where(eq(events.id, event.id));
      expect(after.stage).toBe("draft");
      expect(after.invitesSentAt).toBeNull();
    });

    it("sends nothing to someone the admin excluded", async () => {
      const event = await createEvent();
      await addPerson(event.id);
      await addPerson(event.id);
      const excluded = await addPerson(event.id, { override: "exclude" });

      await sendForm(event.id);

      const invites = await invitesOf(event.id);
      expect(invites).toHaveLength(2);
      expect(invites.map((invite) => invite.personId)).not.toContain(excluded.id);
    });
  });

  describe("remindPending", () => {
    async function collecting() {
      const event = await createEvent({ stage: "collecting" });
      const pending = await addPerson(event.id);
      const answered = await addPerson(event.id, { answerStatus: "participating" });
      const excluded = await addPerson(event.id, { override: "exclude" });
      return { event, pending, answered, excluded };
    }

    it("queues the invite again only for people who haven't answered", async () => {
      const { event, pending } = await collecting();

      const result = await remindPending(event.id);

      const invites = await invitesOf(event.id);
      expect(invites.map((invite) => invite.personId)).toEqual([pending.id]);
      expect(invites[0].kind).toBe("invite");
      expect(result).toEqual({ ok: true, outboxIds: [invites[0].id] });
    });

    it("doesn't pile up on someone whose invite is still queued", async () => {
      const { event, pending } = await collecting();
      await queueMessage(db(), { eventId: event.id, personId: pending.id, kind: "invite" });

      expect(await remindPending(event.id)).toEqual({ ok: true, outboxIds: [] });
      expect(await invitesOf(event.id)).toHaveLength(1);
    });

    it("queues again once the earlier invite has gone out", async () => {
      const { event, pending } = await collecting();
      const id = await queueMessage(db(), { eventId: event.id, personId: pending.id, kind: "invite" });
      await db().update(outboxMessages).set({ state: "sent", wamid: "wamid.1" }).where(eq(outboxMessages.id, id));

      const result = await remindPending(event.id);

      expect(result.ok && result.outboxIds).toHaveLength(1);
    });

    it("refuses outside collecting", async () => {
      const event = await createEvent({ stage: "closed" });
      await addPerson(event.id);
      expect(await remindPending(event.id)).toEqual({ ok: false, reason: "wrong_stage" });
    });

    it("blocks reminders when WhatsApp isn't configured", async () => {
      vi.stubEnv("WHATSAPP_APP_SECRET", "");
      const { event } = await collecting();
      expect(await remindPending(event.id)).toEqual({ ok: false, reason: "whatsapp_not_configured" });
      expect(await invitesOf(event.id)).toHaveLength(0);
    });
  });

  describe("resendInvites", () => {
    it("queues an invite for one person", async () => {
      const event = await createEvent({ stage: "collecting" });
      const person = await addPerson(event.id);

      const result = await resendInvites(event.id, [person.id]);

      const invites = await invitesOf(event.id);
      expect(invites.map((invite) => invite.personId)).toEqual([person.id]);
      expect(result).toEqual({ ok: true, outboxIds: [invites[0].id] });
    });

    it("skips anyone who already answered", async () => {
      const event = await createEvent({ stage: "collecting" });
      const answered = await addPerson(event.id, { answerStatus: "participating" });
      const pending = await addPerson(event.id);

      await resendInvites(event.id, [answered.id, pending.id]);

      const invites = await invitesOf(event.id);
      expect(invites.map((invite) => invite.personId)).toEqual([pending.id]);
    });

    it("ignores someone from another Event", async () => {
      const event = await createEvent({ stage: "collecting" });
      const other = await createEvent({ stage: "collecting" });
      const stranger = await addPerson(other.id);

      expect(await resendInvites(event.id, [stranger.id])).toEqual({ ok: true, outboxIds: [] });
    });
  });
});
