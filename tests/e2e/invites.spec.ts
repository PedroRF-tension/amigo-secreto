import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

/**
 * Sending the form and watching statuses, against a production build and the Graph simulator:
 * SIM_CONTROL_URL=http://127.0.0.1:3131 BASE_URL=... npx playwright test invites
 */
const SIM = process.env.SIM_CONTROL_URL ?? "";
const KEY = process.env.ADMIN_KEY ?? "";

test.skip(!SIM, "needs the Graph simulator: set SIM_CONTROL_URL");

const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1, onnotice: () => {} });

let phoneCounter = Math.floor(Date.now() / 1000) % 1_000_000;

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

async function script(scenario: string, to?: string) {
  const response = await fetch(`${SIM}/__sim/script`, {
    method: "POST",
    body: JSON.stringify({ scenario, to }),
  });
  expect(response.ok).toBe(true);
}

interface SeedPerson {
  name: string;
  answerStatus?: "none" | "participating";
}

/** The add-people UI belongs to another ticket, so these start straight in the database. */
async function seedDraft(name: string, crew: SeedPerson[], stage: "draft" | "collecting" = "draft") {
  const [event] = await sql<{ id: string }[]>`
    insert into events (name, organizer_name, stage) values (${name}, 'Pedro', ${stage}) returning id
  `;
  const people: { id: string; phone: string; name: string; flowToken: string }[] = [];
  for (const person of crew) {
    phoneCounter += 1;
    const phone = `5548990${String(phoneCounter).padStart(6, "0")}`;
    const flowToken = `e2e-flow-token-${phoneCounter}-${event.id}`;
    const [row] = await sql<{ id: string }[]>`
      insert into people (event_id, phone, phone_key, flow_token, panel_name, answer_status, consent_at)
      values (${event.id}, ${phone}, ${`5548${phone.slice(-8)}`}, ${flowToken}, ${person.name},
              ${person.answerStatus ?? "none"}, now())
      returning id
    `;
    people.push({ id: row.id, phone, name: person.name, flowToken });
  }
  return { eventId: event.id, people };
}

const rowOf = (page: Page, name: string) => page.getByRole("row", { name: new RegExp(name) });

test.afterAll(() => sql.end());

test.beforeEach(async ({ page }) => {
  await fetch(`${SIM}/__sim/reset`, { method: "POST" });
  await sql`delete from system_flags where key = 'messaging_paused'`;
  // These tests log in more often than the key's rate limit allows.
  await sql`truncate rate_limits`;
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
});

test("needs at least 2 people to send", async ({ page }, info) => {
  const { eventId } = await seedDraft("Só uma pessoa", [{ name: "Ana Souza" }]);
  await page.goto(`/eventos/${eventId}`);

  await expect(page.getByRole("button", { name: "Enviar formulário" })).toBeDisabled();
  await expect(page.getByText("Adicione pelo menos 2 pessoas para enviar.")).toBeVisible();
  await shot(page, "convites-poucas-pessoas", info.project.name);
});

test("sends the form and watches each status arrive without reloading", async ({ page }, info) => {
  const { eventId, people } = await seedDraft("Natal da firma", [
    { name: "Ana Souza" },
    { name: "Bruno Lima" },
    { name: "Carla Dias" },
    { name: "Diego Alves" },
    { name: "Elisa Rocha" },
  ]);
  await script("normal", people[0].phone);
  await script("never_read", people[1].phone);
  await script("undeliverable_131026", people[2].phone);
  await script("silent", people[3].phone);
  await script("reordered", people[4].phone);

  await page.goto(`/eventos/${eventId}`);
  await shot(page, "convites-rascunho", info.project.name);
  await expect(page.getByText("5 pessoas, convite ainda não enviado")).toBeVisible();
  await expect(rowOf(page, "Ana Souza")).toBeVisible();

  await page.getByRole("button", { name: "Enviar formulário" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("5 pessoas recebem");
  await shot(page, "convites-confirmar", info.project.name);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();

  await expect(page.getByRole("button", { name: "Enviar formulário" })).toBeHidden();

  await expect(rowOf(page, "Ana Souza")).toContainText("Lido", { timeout: 20_000 });
  // Only now: while every invite is still queued, there's nobody to remind.
  await expect(page.getByRole("button", { name: "Lembrar pendentes" })).toBeVisible();
  await expect(rowOf(page, "Bruno Lima")).toContainText("Entregue");
  await expect(rowOf(page, "Bruno Lima")).toContainText("Leitura desconhecida");
  await expect(rowOf(page, "Carla Dias")).toContainText("Falhou");
  await expect(rowOf(page, "Carla Dias")).toContainText("Não foi possível entregar");
  await expect(rowOf(page, "Diego Alves")).toContainText("Enviado");
  await expect(rowOf(page, "Elisa Rocha")).toContainText("Lido");
  await shot(page, "convites-status", info.project.name);

  // Each person has their own token, and neither it nor anything else secret reaches the page.
  const sends = (await (await fetch(`${SIM}/__sim/sends`)).json()) as { to: string; template: unknown }[];
  expect(sends).toHaveLength(5);
  for (const person of people) {
    const sent = sends.find((send) => send.to === person.phone);
    expect(JSON.stringify(sent?.template)).toContain(person.flowToken);
    expect(await page.content()).not.toContain(person.flowToken);
  }

});

test("invites someone added while the form is open", async ({ page }) => {
  const { eventId } = await seedDraft("Chegou depois", [{ name: "Ana Souza" }, { name: "Bruno Lima" }], "collecting");
  await page.goto(`/eventos/${eventId}`);

  phoneCounter += 1;
  await page.getByRole("button", { name: "Adicionar pessoas" }).click();
  await page.getByLabel("Números").fill(`Carla Dias, 4899${String(phoneCounter).padStart(7, "0")}`);
  await page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" }).check({ force: true });
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();

  await expect(rowOf(page, "Carla Dias")).toContainText("Lido", { timeout: 20_000 });
});

test("each row leads to the person's own page", async ({ page }) => {
  const { eventId, people } = await seedDraft(
    "Linha com link",
    [{ name: "Ana Souza" }, { name: "Bruno Lima", answerStatus: "participating" }],
    "collecting",
  );
  await page.goto(`/eventos/${eventId}`);

  // Ana can be chosen for a resend, but tapping her row still navigates until the admin starts selecting.
  await rowOf(page, "Ana Souza").getByText("Ana Souza").click();

  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}/pessoas/${people[0].id}$`));
  await expect(page.getByRole("heading", { name: "Ana Souza" })).toBeVisible();
});

test("reminds only who's pending, and resends to one chosen person", async ({ page }, info) => {
  test.setTimeout(90_000);
  const { eventId, people } = await seedDraft(
    "Lembretes",
    [
      { name: "Ana Souza" },
      { name: "Bruno Lima" },
      { name: "Carla Dias", answerStatus: "participating" },
    ],
    "collecting",
  );
  await page.goto(`/eventos/${eventId}`);
  await expect(page.getByText("2 pessoas pendentes")).toBeVisible();
  await expect(rowOf(page, "Carla Dias")).toContainText("Respondeu");

  await page.getByRole("button", { name: "Lembrar pendentes" }).click();
  await page.getByRole("button", { name: "Lembrar", exact: true }).click();
  await expect(rowOf(page, "Ana Souza")).toContainText("Lido", { timeout: 20_000 });
  await expect(rowOf(page, "Bruno Lima")).toContainText("Lido", { timeout: 20_000 });

  let sends = (await (await fetch(`${SIM}/__sim/sends`)).json()) as { to: string; refused: unknown }[];
  expect(sends.map((send) => send.to).sort()).toEqual([people[0].phone, people[1].phone].sort());

  // Past the 6 s pair limit, so the resend goes straight out.
  await page.waitForTimeout(6_500);
  await script("never_read", people[0].phone);
  await page.getByRole("button", { name: "Selecionar" }).click();
  // Whoever answered can't be chosen at all: their rows have no checkbox.
  await expect(page.getByRole("checkbox", { name: /Ana Souza/ })).toBeEnabled();
  await expect(page.getByRole("checkbox", { name: /Carla Dias/ })).toHaveCount(0);
  // While selecting, a tap on the row chooses the person instead of leaving the page.
  await rowOf(page, "Ana Souza").getByText("Ana Souza").click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
  await expect(page.getByRole("toolbar")).toBeVisible();
  await shot(page, "convites-selecao", info.project.name);
  await page.getByRole("button", { name: "Reenviar convite" }).click();

  await expect(rowOf(page, "Ana Souza")).toContainText("Entregue", { timeout: 20_000 });
  sends = (await (await fetch(`${SIM}/__sim/sends`)).json()) as { to: string; refused: unknown }[];
  expect(sends.filter((send) => send.to === people[0].phone)).toHaveLength(2);
  expect(sends.filter((send) => send.to === people[1].phone)).toHaveLength(1);
});

test("pauses the queue on a global failure and resumes from the banner", async ({ page }, info) => {
  const { eventId, people } = await seedDraft("Fluxo limitado", [{ name: "Ana Souza" }, { name: "Bruno Lima" }]);
  await script("flow_throttled_132069_refused", people[0].phone);
  await script("flow_throttled_132069_refused", people[1].phone);

  await page.goto(`/eventos/${eventId}`);
  await page.getByRole("button", { name: "Enviar formulário" }).click();
  await page.getByRole("button", { name: "Enviar", exact: true }).click();

  await expect(page.getByText("Envios pausados")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText("A Meta bloqueou ou limitou o formulário.")).toBeVisible();
  await expect(rowOf(page, "Ana Souza")).toContainText("Na fila");
  await expect(rowOf(page, "Bruno Lima")).toContainText("Na fila");
  await shot(page, "convites-pausa", info.project.name);

  // Meta has fixed it. Without this, whichever refusal is still scripted would rightly pause again.
  await fetch(`${SIM}/__sim/reset`, { method: "POST" });
  await page.getByRole("button", { name: "Retomar envios" }).click();

  await expect(page.getByText("Envios pausados")).toBeHidden();
  await expect(rowOf(page, "Ana Souza")).toContainText("Lido", { timeout: 30_000 });
  await expect(rowOf(page, "Bruno Lima")).toContainText("Lido", { timeout: 30_000 });
});
