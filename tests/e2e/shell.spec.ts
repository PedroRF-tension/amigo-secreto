import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

const KEY = process.env.ADMIN_KEY ?? "";

/** Waits for HeroUI's entrance animations, such as the stepper's check mark, before the screenshot. */
async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

/** Several projects run in a row, which would otherwise trip the key's rate limit. */
test.beforeAll(async () => {
  const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1, onnotice: () => {} });
  await sql`truncate rate_limits`;
  await sql.end();
});

test.beforeEach(async ({ page }) => {
  await page.goto("/entrar");
});

test("rejects a wrong key", async ({ page }, info) => {
  await page.getByLabel("Chave de acesso").fill("errada");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("Chave incorreta.")).toBeVisible();
  await shot(page, "entrar-erro", info.project.name);
});

test("lets someone retry after a wrong key", async ({ page }) => {
  await page.getByLabel("Chave de acesso").fill("errada");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("Chave incorreta.")).toBeVisible();

  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
});

test("walks the shell with a right key", async ({ page }, info) => {
  await shot(page, "entrar", info.project.name);
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();

  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
  const ongoing = page.getByRole("region", { name: "Em andamento", exact: true });
  const done = page.getByRole("region", { name: "Concluídos", exact: true });
  await expect(ongoing.getByRole("link", { name: /Natal da família/ })).toContainText(/\d+ pessoas?, convite não enviado/);
  await expect(ongoing.getByRole("link", { name: /Firma 2026/ })).toContainText(/\d+ de \d+ respond.* · prazo\s/);
  await expect(ongoing.getByRole("link", { name: /Amigos da faculdade/ })).toContainText("Esperando sua revisão");
  await expect(done.getByRole("link", { name: /Natal 2025/ })).toContainText("Sorteio feito");
  await shot(page, "eventos", info.project.name);

  for (const [slug, name] of [
    ["rascunho", "Natal da família"],
    ["aberto", "Firma 2026"],
    ["apuracao", "Amigos da faculdade"],
    ["sorteado", "Natal 2025"],
  ]) {
    await page.goto("/");
    await page.getByRole("link", { name: new RegExp(name) }).click();
    await expect(page.getByRole("heading", { name })).toBeVisible();
    await shot(page, `evento-${slug}`, info.project.name);
  }

  for (const tab of ["Votos", "Resultado", "Ajustes"]) {
    await page.getByRole("tab", { name: tab }).click();
    await shot(page, `area-${tab.toLowerCase()}`, info.project.name);
  }

  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page.getByLabel("Chave de acesso")).toBeVisible();
});
