import { describe, expect, it } from "vitest";
import type { Delivery } from "./derive";
import { inviteFunnel, inviteStep, type InviteStep } from "./funnel";

const delivery = (state: Delivery["state"], cancelled = false): Delivery => ({
  state,
  delivered: state === "delivered" || state === "read",
  read: state === "read" ? true : "unknown",
  errorCode: null,
  cancelled,
});

const waiting = { answerStatus: "none", openedAt: null } as const;

describe("inviteStep", () => {
  it("follows the delivery while nothing else is known", () => {
    expect(inviteStep(waiting, null)).toBe("not_sent");
    expect(inviteStep(waiting, delivery("queued"))).toBe("queued");
    expect(inviteStep(waiting, delivery("sent"))).toBe("sent");
    expect(inviteStep(waiting, delivery("delivered"))).toBe("delivered");
    expect(inviteStep(waiting, delivery("read"))).toBe("read");
    expect(inviteStep(waiting, delivery("failed"))).toBe("failed");
  });

  it("treats a send dropped for not being needed as never sent", () => {
    expect(inviteStep(waiting, delivery("failed", true))).toBe("not_sent");
  });

  it("lets opening and answering beat the delivery, as the people list does", () => {
    const opened = { ...waiting, openedAt: new Date() };
    expect(inviteStep(opened, delivery("sent"))).toBe("opened");
    expect(inviteStep(opened, delivery("failed"))).toBe("failed");
    expect(inviteStep({ answerStatus: "participating", openedAt: null }, delivery("failed"))).toBe("answered");
  });

  it("lets a force-include bring back someone whose old answer was not to participate", () => {
    expect(inviteStep({ answerStatus: "declined", openedAt: null, override: "include" }, delivery("read"))).toBe("answered");
  });

  it("puts anyone the Event stopped waiting for out, whatever they did", () => {
    expect(inviteStep({ answerStatus: "declined", openedAt: new Date() }, delivery("read"))).toBe("out");
    expect(inviteStep({ ...waiting, override: "exclude" }, delivery("read"))).toBe("out");
    expect(inviteStep({ answerStatus: "participating", openedAt: null, removedFromDrawAt: new Date() }, null)).toBe("out");
  });
});

describe("inviteFunnel", () => {
  const people = (...steps: InviteStep[]) => steps.map((step) => ({ step }));

  it("counts each person at every step they got past", () => {
    expect(inviteFunnel(people("answered", "opened", "read", "delivered", "sent", "failed", "queued", "not_sent"))).toEqual({
      total: 8,
      invited: 5,
      delivered: 4,
      read: 3,
      opened: 2,
      answered: 1,
      failed: 1,
    });
  });

  it("leaves people who are out of the Event out of the whole funnel", () => {
    expect(inviteFunnel(people("out", "answered", "out"))).toEqual({
      total: 1,
      invited: 1,
      delivered: 1,
      read: 1,
      opened: 1,
      answered: 1,
      failed: 0,
    });
  });

  it("is all zeros for an Event with nobody in it", () => {
    expect(inviteFunnel([])).toEqual({ total: 0, invited: 0, delivered: 0, read: 0, opened: 0, answered: 0, failed: 0 });
  });
});
