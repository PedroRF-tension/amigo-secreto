import { expect, test, type Locator, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { renderTemplate, type TemplateMessage } from "../../src/whatsapp/templates";
import { chainOf, deleteEvent, FULL_CREW, logIn, seedEvent, updatesOf } from "./helpers/draw-event";

/**
 * The draw and its messages, against a production build and the Graph simulator:
 * SIM_CONTROL_URL=http://127.0.0.1:3161 BASE_URL=... npx playwright test draw
 */
const SIM = process.env.SIM_CONTROL_URL ?? "";

test.skip(!SIM, "needs the Graph simulator: set SIM_CONTROL_URL");

let created: string[] = [];
let pageErrors: string[];

test.beforeEach(async ({ page }) => {
  created = [];
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await fetch(`${SIM}/__sim/reset`, { method: "POST" });
  await db().delete(schema.systemFlags).where(eq(schema.systemFlags.key, "messaging_paused"));
  await logIn(page);
});

test.afterEach(async () => {
  for (const eventId of created) await deleteEvent(eventId);
  // Hydration mismatches and crashes only show up here in a production build.
  expect(pageErrors).toEqual([]);
});

async function seeded(...args: Parameters<typeof seedEvent>) {
  const event = await seedEvent(...args);
  created.push(event.eventId);
  return event;
}

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

async function script(scenario: string, to: string) {
  const response = await fetch(`${SIM}/__sim/script`, { method: "POST", body: JSON.stringify({ scenario, to }) });
  expect(response.ok).toBe(true);
}

interface SimSend {
  to: string;
  wamid: string | null;
  template: TemplateMessage;
}

const sends = async () => ((await (await fetch(`${SIM}/__sim/sends`)).json()) as SimSend[]).filter((send) => send.wamid);
const inbox = async (phone: string) =>
  (await sends()).filter((send) => send.to === phone).map((send) => renderTemplate(send.template));

function resultRow(page: Page, name: string): Locator {
  return page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: name });
}

test("a tie keeps the button off and says why", async ({ page }, info) => {
  const { eventId } = await seeded("Empate no sorteio", [
    { name: "Ana Souza", ticks: [0], price: 0 },
    { name: "Bruno Lima", ticks: [1], price: 0 },
  ]);

  await page.goto(`/eventos/${eventId}`);

  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeDisabled();
  await expect(page.getByText("Há um empate na variação.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reabrir formulário" })).toBeVisible();
  await shot(page, "sorteio-empate", info.project.name);
});

test("settling the tie turns the button on", async ({ page }) => {
  const { eventId } = await seeded("Empate resolvido", [
    { name: "Ana Souza", ticks: [0], price: 0 },
    { name: "Bruno Lima", ticks: [1], price: 0 },
    { name: "Carla Dias", ticks: [0, 1], price: 0 },
  ]);
  await page.goto(`/eventos/${eventId}`);
  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeDisabled();

  await page.getByRole("region", { name: "Variação" }).getByText("Amigolate").click();

  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeEnabled();
});

test("fewer than 2 eligible People keeps the button off", async ({ page }) => {
  const { eventId } = await seeded("Só uma pessoa", [
    { name: "Ana Souza", ticks: [0], price: 0 },
    { name: "Bruno Lima", answer: "none" },
  ]);

  await page.goto(`/eventos/${eventId}`);

  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeDisabled();
  await expect(page.getByText("O sorteio precisa de pelo menos 2 pessoas participando.")).toBeVisible();
});

test("a blocked auto-draw shows a banner, and goes when the admin settles it", async ({ page }, info) => {
  const { eventId } = await seeded(
    "Sorteio automático parado",
    [
      { name: "Ana Souza", ticks: [0], price: 0 },
      { name: "Bruno Lima", ticks: [1], price: 0 },
      { name: "Carla Dias", ticks: [1], price: 0 },
    ],
    {
      closeReason: "deadline",
      autoDraw: true,
      deadlineAt: new Date(Date.now() - 60_000),
      autoDrawBlockedReason: "too_few_eligible",
    },
  );
  // Whichever Variation it is, only one person ticked the first: pick it so too few are eligible.
  const [first] = await db().select().from(schema.variations).where(eq(schema.variations.eventId, eventId));
  await db().update(schema.events).set({ variationOverrideId: first.id }).where(eq(schema.events.id, eventId));

  await page.goto(`/eventos/${eventId}`);

  await expect(page.getByText("O sorteio automático não rodou")).toBeVisible();
  await expect(page.getByText("O sorteio precisa de pelo menos 2 pessoas participando.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeDisabled();
  await shot(page, "sorteio-automatico-parado", info.project.name);

  await page.getByRole("region", { name: "Variação" }).getByRole("button", { name: "Voltar para a apuração" }).click();

  await expect(page.getByText("O sorteio automático não rodou")).toBeHidden();
  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeEnabled();
});

test("a dropped connection during the draw says so instead of crashing", async ({ page, context }) => {
  const { eventId } = await seeded("Sem conexão", FULL_CREW);
  await page.goto(`/eventos/${eventId}`);

  await page.getByRole("button", { name: "Sortear", exact: true }).click();
  await context.setOffline(true);
  await page.getByRole("alertdialog").getByRole("button", { name: "Sortear", exact: true }).click();

  await expect(page.getByText("Não deu para salvar")).toBeVisible();
  await context.setOffline(false);
  const [event] = await db().select().from(schema.events).where(eq(schema.events.id, eventId));
  expect(event.stage).toBe("closed");
});

test("the draw reaches everyone, and a repair messages only the removed person's giver", async ({ page }, info) => {
  test.setTimeout(180_000);
  const { eventId, people } = await seeded("Natal da firma", FULL_CREW);
  const [ana, bruno, carla, diego, elisa, fabio, gabi, heitor, iara] = people;
  const inLoop = [ana, bruno, carla, diego, elisa, fabio];
  // Everyone in the loop ends up removed or blocked below, and Fábio is who's left beside Carla.
  expect(fabio.name).toBe("Fábio Nunes");
  await script("undeliverable_131026", ana.phone);
  await script("never_read", bruno.phone);
  await script("silent", carla.phone);

  await page.goto(`/eventos/${eventId}`);
  await shot(page, "sorteio-pronto", info.project.name);

  await page.getByRole("button", { name: "Sortear", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Inimigo Secreto, Até R$ 50.");
  await expect(dialog).toContainText("6 pessoas recebem o resultado e 1 pessoa recebe o aviso de fora");
  await shot(page, "sorteio-confirmar", info.project.name);
  await dialog.getByRole("button", { name: "Sortear", exact: true }).click();

  // Lands on delivery, with no way left to change or redraw anything.
  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reabrir formulário" })).toHaveCount(0);

  // Statuses arrive without reloading.
  await expect(resultRow(page, "Diego Alves")).toContainText("Lido", { timeout: 30_000 });
  await expect(resultRow(page, "Ana Souza")).toContainText("Falhou", { timeout: 30_000 });
  await expect(resultRow(page, "Ana Souza")).toContainText("Não foi possível entregar");
  await expect(resultRow(page, "Bruno Lima")).toContainText("Entregue", { timeout: 30_000 });
  await expect(resultRow(page, "Carla Dias")).toContainText("Enviado", { timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Aviso de fora" }).getByRole("listitem").filter({ hasText: "Gabi Prado" })).toBeVisible();
  await expect(resultRow(page, "Gabi Prado")).toContainText("Lido", { timeout: 30_000 });
  await expect(page.getByRole("tabpanel").getByRole("listitem")).toHaveCount(7);
  await shot(page, "resultado-entrega", info.project.name);

  // What each person read: their own target, nobody else's, and nothing for who shouldn't hear.
  const chain = await chainOf(eventId);
  const nameOf = (id: string | undefined) => people.find((person) => person.id === id)?.name;
  for (const person of inLoop) {
    const target = nameOf(chain.find((pair) => pair.giverId === person.id)?.receiverId);
    const [message, ...others] = await inbox(person.phone);
    expect(others).toEqual([]);
    expect(message).toContain("O sorteio do amigo secreto *Natal da firma* foi realizado.");
    expect(message).toContain(`Você tirou: *${target}*`);
    expect(message).toContain("Modalidade: *Inimigo Secreto*\n💵 Faixa de preço: *Até R$ 50*");
  }
  expect(await inbox(gabi.phone)).toEqual([
    "*Aviso do sorteio*\n\n✅ O sorteio do amigo secreto *Natal da firma* foi realizado.\n\n🎯 Modalidade escolhida: *Inimigo Secreto*\n\nℹ️ _Você não marcou essa modalidade, por isso não participa desta rodada._\n\nMensagem automática do amigo secreto",
  ]);
  expect(await inbox(heitor.phone)).toEqual([]);
  expect(await inbox(iara.phone)).toEqual([]);

  // A failed Result goes out again from its own row.
  await page.waitForTimeout(6_500);
  await resultRow(page, "Ana Souza").getByRole("button", { name: "Reenviar" }).click();
  await shot(page, "resultado-reenviar", info.project.name);
  await page.getByRole("alertdialog").getByRole("button", { name: "Reenviar" }).click();
  await expect(resultRow(page, "Ana Souza")).toContainText("Lido", { timeout: 30_000 });
  expect(await inbox(ana.phone)).toHaveLength(2);

  // Repair: everything from here is what the removed person's giver, and only they, should see.
  const giverOfDiego = people.find((person) => person.id === chain.find((p) => p.receiverId === diego.id)?.giverId);
  const newTarget = nameOf(chain.find((pair) => pair.giverId === diego.id)?.receiverId);
  if (!giverOfDiego) throw new Error("Diego has no giver");
  const countBefore = (await sends()).length;
  await page.waitForTimeout(6_500);

  await page.goto(`/eventos/${eventId}/pessoas/${diego.id}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("o painel não mostra quem é");
  await shot(page, "reparo-confirmar", info.project.name);
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
  await expect(resultRow(page, "Diego Alves")).toContainText("Fora do sorteio");
  await expect(resultRow(page, "Diego Alves").getByRole("button", { name: "Reenviar" })).toHaveCount(0);
  await expect(page.getByText("1 mensagem depois de ajustar o sorteio")).toBeVisible();

  await expect.poll(async () => (await sends()).length, { timeout: 30_000 }).toBe(countBefore + 1);
  const [update] = (await sends()).slice(countBefore);
  expect(update.to).toBe(giverOfDiego.phone);
  expect(update.template.name).toBe("amigo_secreto_resultado_r5");
  expect(renderTemplate(update.template)).toContain("O sorteio do amigo secreto *Natal da firma (atualizado)* foi realizado.");
  expect(renderTemplate(update.template)).toContain(`Você tirou: *${newTarget}*`);
  await shot(page, "resultado-reparo", info.project.name);

  // Diego's page knows he's out, and offers nothing.
  await page.goto(`/eventos/${eventId}/pessoas/${diego.id}`);
  await expect(page.getByText("Fora do sorteio")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tirar do sorteio" })).toHaveCount(0);

  // A left-out person can't be repaired.
  await page.goto(`/eventos/${eventId}/pessoas/${gabi.id}`);
  await expect(page.getByText("Essa pessoa não está no sorteio")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tirar do sorteio" })).toHaveCount(0);

  // A failed Update shows only as a count, and goes out again without naming anyone.
  const links = await chainOf(eventId);
  const giverOfElisa = people.find((person) => person.id === links.find((p) => p.receiverId === elisa.id)?.giverId);
  if (!giverOfElisa) throw new Error("Elisa has no giver");
  await script("undeliverable_131026", giverOfElisa.phone);
  await page.waitForTimeout(6_500);
  await page.goto(`/eventos/${eventId}/pessoas/${elisa.id}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
  await expect(page.getByText("2 mensagens depois de ajustar o sorteio")).toBeVisible();
  await expect(page.getByText("1 falhou")).toBeVisible({ timeout: 30_000 });
  await shot(page, "resultado-atualizacao-falhou", info.project.name);

  await page.waitForTimeout(6_500);
  await page.getByRole("button", { name: "Reenviar falhas" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reenviar", exact: true }).click();
  await expect(page.getByText("1 falhou")).toBeHidden({ timeout: 30_000 });
  await expect.poll(async () => (await updatesOf(eventId)).every((row) => row.state === "sent"), { timeout: 30_000 }).toBe(true);
  expect((await inbox(giverOfElisa.phone)).at(-1)).toContain("(atualizado)");

  // Down to 3, one more leaves a mutual pair, and then removal is blocked at 2.
  await page.waitForTimeout(6_500);
  await page.goto(`/eventos/${eventId}/pessoas/${ana.id}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
  await page.waitForTimeout(6_500);
  await page.goto(`/eventos/${eventId}/pessoas/${bruno.id}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));

  await page.goto(`/eventos/${eventId}/pessoas/${carla.id}`);
  await expect(page.getByText("Com só 2 pessoas no sorteio, não dá para tirar ninguém.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tirar do sorteio" })).toHaveCount(0);
  await shot(page, "reparo-bloqueado", info.project.name);
});

test("the deadline sweep auto-draws, and the open page follows on its own", async ({ page }, info) => {
  test.setTimeout(180_000);
  const { eventId, people } = await seeded("Prazo automático", FULL_CREW, {
    stage: "collecting",
    closeReason: null,
    closedAt: null,
    autoDraw: true,
    deadlineAt: new Date(Date.now() + 24 * 60 * 60_000),
  });
  await page.goto(`/eventos/${eventId}`);
  await expect(page.getByRole("button", { name: "Fechar formulário" })).toBeVisible();

  await db()
    .update(schema.events)
    .set({ deadlineAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.events.id, eventId));

  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveAttribute("aria-selected", "true", {
    timeout: 150_000,
  });
  const [event] = await db().select().from(schema.events).where(eq(schema.events.id, eventId));
  expect(event.stage).toBe("drawn");
  expect(event.closeReason).toBe("deadline");
  await expect(resultRow(page, "Ana Souza")).toContainText("Lido", { timeout: 30_000 });
  expect((await inbox(people[0].phone))[0]).toContain("Você tirou:");
  await shot(page, "sorteio-automatico", info.project.name);
});
