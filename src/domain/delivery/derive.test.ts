import { describe, expect, it } from "vitest";
import { deriveDelivery, personStatus, type StatusEvent } from "./derive";

const sent = { state: "sent", errorCode: null, errorDetail: null } as const;
const statuses = (...names: string[]): StatusEvent[] => names.map((status) => ({ status, errorCode: null }));

describe("deriveDelivery", () => {
  it("is queued until the send is recorded", () => {
    expect(deriveDelivery({ state: "queued", errorCode: null, errorDetail: null }, []).state).toBe("queued");
  });

  it("is sent once the send is recorded, even before any webhook", () => {
    expect(deriveDelivery(sent, []).state).toBe("sent");
  });

  it("ignores duplicates and arrival order", () => {
    const expected = deriveDelivery(sent, statuses("sent", "delivered", "read"));
    expect(expected.state).toBe("read");
    expect(deriveDelivery(sent, statuses("read", "delivered", "sent"))).toEqual(expected);
    expect(deriveDelivery(sent, statuses("sent", "sent", "read", "delivered", "read"))).toEqual(expected);
  });

  it("treats read as delivered even if delivered was skipped", () => {
    const delivery = deriveDelivery(sent, statuses("sent", "read"));
    expect(delivery.state).toBe("read");
    expect(delivery.delivered).toBe(true);
  });

  it("reports a missing read as unknown, never as not read", () => {
    const delivery = deriveDelivery(sent, statuses("sent", "delivered"));
    expect(delivery.state).toBe("delivered");
    expect(delivery.delivered).toBe(true);
    expect(delivery.read).toBe("unknown");
  });

  it("reports a read message as read", () => {
    expect(deriveDelivery(sent, statuses("read")).read).toBe(true);
  });

  it("fails on a failed status, with its code", () => {
    const delivery = deriveDelivery(sent, [
      { status: "sent", errorCode: null },
      { status: "failed", errorCode: 131026 },
    ]);
    expect(delivery.state).toBe("failed");
    expect(delivery.errorCode).toBe(131026);
    expect(delivery.delivered).toBe(false);
  });

  it("lets proof of delivery beat a failure, whatever the order", () => {
    const delivery = deriveDelivery(sent, [
      { status: "delivered", errorCode: null },
      { status: "failed", errorCode: 131026 },
    ]);
    expect(delivery.state).toBe("delivered");
  });

  it("fails when the send itself was refused", () => {
    const delivery = deriveDelivery({ state: "failed", errorCode: 131026, errorDetail: "x" }, []);
    expect(delivery.state).toBe("failed");
    expect(delivery.errorCode).toBe(131026);
  });

  it("ignores statuses it doesn't know", () => {
    expect(deriveDelivery(sent, statuses("warning", "deleted")).state).toBe("sent");
  });
});

describe("personStatus", () => {
  const person = { answerStatus: "none", openedAt: null } as const;
  const delivery = (state: Parameters<typeof deriveDelivery>[0], events: StatusEvent[] = []) =>
    deriveDelivery(state, events);

  it("shows no invite yet", () => {
    expect(personStatus(person, null)).toMatchObject({ label: "Não enviado", detail: null });
  });

  it("shows each delivery state", () => {
    expect(personStatus(person, delivery({ state: "queued", errorCode: null, errorDetail: null })).label).toBe("Na fila");
    expect(personStatus(person, delivery(sent)).label).toBe("Enviado");
    expect(personStatus(person, delivery(sent, statuses("read"))).label).toBe("Lido");
  });

  it("says a delivered message's read state is unknown", () => {
    expect(personStatus(person, delivery(sent, statuses("delivered")))).toMatchObject({
      label: "Entregue",
      detail: "Leitura desconhecida",
    });
  });

  it("shows 131026 as couldn't deliver, not as not on WhatsApp", () => {
    expect(personStatus(person, delivery(sent, [{ status: "failed", errorCode: 131026 }]))).toMatchObject({
      label: "Falhou",
      color: "danger",
      detail: "Não foi possível entregar",
    });
  });

  it("shows other failures as couldn't send", () => {
    expect(personStatus(person, delivery(sent, [{ status: "failed", errorCode: 131009 }])).detail).toBe(
      "Não foi possível enviar",
    );
  });

  it("explains an invite that stopped being needed", () => {
    const cancelled = delivery({ state: "failed", errorCode: null, errorDetail: "not_needed" });
    expect(personStatus(person, cancelled)).toMatchObject({ label: "Não enviado", detail: null });
  });

  it("moves on to opened, then answered", () => {
    const read = delivery(sent, statuses("read"));
    expect(personStatus({ answerStatus: "none", openedAt: new Date() }, read).label).toBe("Abriu");
    expect(personStatus({ answerStatus: "participating", openedAt: new Date() }, read).label).toBe("Respondeu");
  });

  it("colors status as success, warning or danger, because accent means actions and selection", () => {
    const read = delivery(sent, statuses("read"));
    expect(personStatus(person, delivery(sent, statuses("delivered"))).color).toBe("success");
    expect(personStatus(person, read).color).toBe("success");
    expect(personStatus({ answerStatus: "none", openedAt: new Date() }, read).color).toBe("warning");
    expect(personStatus({ answerStatus: "participating", openedAt: new Date() }, read).color).toBe("success");
  });

  it("keeps a failed reminder visible for someone who opened but didn't answer", () => {
    const failed = delivery(sent, [{ status: "failed", errorCode: 131026 }]);
    expect(personStatus({ answerStatus: "none", openedAt: new Date() }, failed).label).toBe("Falhou");
  });

  it("says a chain repair took them out, whatever they had answered", () => {
    const read = delivery(sent, statuses("read"));
    const person = { answerStatus: "participating", openedAt: new Date(), removedFromDrawAt: new Date() } as const;
    expect(personStatus(person, read)).toEqual({ label: "Fora do sorteio", color: "default", detail: null });
  });

  it("shows an answer even if the only invite failed", () => {
    const failed = delivery(sent, [{ status: "failed", errorCode: 131026 }]);
    expect(personStatus({ answerStatus: "participating", openedAt: null }, failed).label).toBe("Respondeu");
  });
});
