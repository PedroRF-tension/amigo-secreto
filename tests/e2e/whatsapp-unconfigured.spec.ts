import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

/**
 * A fresh install: a production build started with no WhatsApp variables, on a database of its own. Its
 * jobs would take the app's sends and skip them if the two shared one, as `npm run rehearsal` sets up:
 * UNCONFIGURED_URL=http://127.0.0.1:3132 UNCONFIGURED_DATABASE_URL=postgres://...
 */
const BASE = process.env.UNCONFIGURED_URL ?? "";
const DATABASE = process.env.UNCONFIGURED_DATABASE_URL ?? "";
const KEY = process.env.ADMIN_KEY ?? "";

test.skip(!BASE || !DATABASE, "needs a fresh install: set UNCONFIGURED_URL and UNCONFIGURED_DATABASE_URL");
test.use({ baseURL: BASE });

const sql = postgres(DATABASE, {
  max: 1,
  onnotice: () => {},
});

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

async function logIn(page: Page) {
  await sql`truncate rate_limits`;
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
}

/** Leaves the list empty for whichever test or project comes next. */
test.afterEach(() => sql`delete from events`);
test.afterAll(() => sql.end());

test("offers the first Event from an empty list", async ({ page }, info) => {
  await logIn(page);

  await expect(page.getByText("Nenhum evento ainda")).toBeVisible();
  await expect(page.getByText("WhatsApp não configurado")).toBeVisible();
  await shot(page, "lista-vazia", info.project.name);
  await page.getByRole("link", { name: "Novo evento" }).click();
  await expect(page.getByRole("heading", { name: "Novo evento" })).toBeVisible();
});

test("shows the banner and blocks sends while the rest of the panel works", async ({ page }, info) => {
  const [event] = await sql<{ id: string }[]>`
    insert into events (name, organizer_name) values ('Sem WhatsApp', 'Pedro') returning id
  `;
  for (const suffix of ["01", "02"]) {
    await sql`
      insert into people (event_id, phone, phone_key, flow_token, panel_name, consent_at)
      values (${event.id}, ${`55489900000${suffix}`}, ${`5548${"900000" + suffix}`},
              ${`unconfigured-${event.id}-${suffix}`}, ${`Pessoa ${suffix}`}, now())
    `;
  }

  await logIn(page);
  await expect(page.getByText("WhatsApp não configurado")).toBeVisible();

  await page.goto(`/eventos/${event.id}`);
  await expect(page.getByText("WhatsApp não configurado")).toBeVisible();
  await expect(page.getByRole("button", { name: "Enviar formulário" })).toBeDisabled();
  await expect(page.getByRole("row", { name: /Pessoa 01/ })).toBeVisible();
  await shot(page, "whatsapp-nao-configurado", info.project.name);

  await page.getByRole("tab", { name: "Ajustes" }).click();
  await expect(page.getByText("Organização")).toBeVisible();
});

test("a failure says so in Portuguese, and trying again recovers", async ({ page }, info) => {
  await logIn(page);
  await sql`alter table events rename to events_away`;
  try {
    await page.goto("/");
    await expect(page.getByText("Não deu para abrir esta página")).toBeVisible();
    await shot(page, "erro", info.project.name);
  } finally {
    await sql`alter table events_away rename to events`;
  }

  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(page.getByText("Nenhum evento ainda")).toBeVisible();
});

test("refuses every WhatsApp request while it isn't configured", async ({ request }) => {
  const flow = await request.post("/api/whatsapp/flow", { data: {} });
  const webhook = await request.post("/api/whatsapp/webhook", { data: {} });
  expect(flow.ok()).toBe(false);
  expect(webhook.ok()).toBe(false);
});
