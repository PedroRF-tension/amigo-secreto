import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

/** Needs `npm run db:seed -- --reset`. The simulator walk also needs SIM_URL pointing at dev/simulator/flow. */
const KEY = process.env.ADMIN_KEY ?? "";
const SIM_URL = process.env.SIM_URL;

const sql = postgres(process.env.DATABASE_URL ?? "", { max: 1, onnotice: () => {} });

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

async function logIn(page: Page) {
  // These tests log in more often than the key's rate limit allows.
  await sql`truncate rate_limits`;
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
}

async function seededPerson(eventName: string, status: "none" | "participating") {
  const [row] = await sql<{ eventId: string; personId: string; token: string }[]>`
    select e.id as "eventId", p.id as "personId", p.flow_token as token
    from people p join events e on e.id = p.event_id
    where e.name = ${eventName} and p.answer_status = ${status}
    order by p.created_at limit 1`;
  return row;
}

/** A fresh person, because each Playwright project repeats the walk and an Answer is final. */
async function freshPerson(eventName: string) {
  const [event] = await sql<{ id: string }[]>`select id from events where name = ${eventName}`;
  const digits = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const token = randomBytes(32).toString("base64url");
  const [person] = await sql<{ id: string }[]>`
    insert into people (event_id, phone, phone_key, flow_token, consent_at)
    values (${event.id}, ${`5548${digits}`}, ${`5548${digits}`}, ${token}, now())
    returning id`;
  return { eventId: event.id, personId: person.id, token };
}

test.afterAll(async () => {
  await sql.end();
});

test.describe("the person view", () => {
  test("shows who answered, with votes, Price Range and observation", async ({ page }, info) => {
    await logIn(page);
    const { eventId, personId, token } = await seededPerson("Firma 2026", "participating");
    const response = await page.goto(`/eventos/${eventId}/pessoas/${personId}`);

    await expect(page.getByRole("heading", { name: "Ana Souza" })).toBeVisible();
    await expect(page.getByText("Respondeu", { exact: true })).toBeVisible();
    await expect(page.getByText("Inimigo Secreto")).toBeVisible();
    await expect(page.getByText("Amigolate")).toBeVisible();
    await expect(page.getByText("R$ 50 a R$ 100")).toBeVisible();
    await expect(page.getByText("Alergia a amendoim")).toBeVisible();
    await expect(page.getByRole("button", { name: "Reenviar convite" })).toHaveCount(0);
    await shot(page, "pessoa-respondeu", info.project.name);

    // The flow token is the person's credential: neither the HTML nor the React payload may carry it.
    expect(await response?.text()).not.toContain(token);
    expect(await page.content()).not.toContain(token);

    await page.getByRole("link", { name: "Firma 2026" }).click();
    await expect(page.getByRole("heading", { name: "Firma 2026" })).toBeVisible();
  });

  test("shows a legacy declined row as not participating, and never mentions declining", async ({ page }, info) => {
    await logIn(page);
    const { eventId, personId } = await freshPerson("Firma 2026");
    await sql`update people set answer_status = 'declined', full_name = 'Elisa Rocha' where id = ${personId}`;
    await page.goto(`/eventos/${eventId}/pessoas/${personId}`);

    await expect(page.getByRole("heading", { name: "Elisa Rocha" })).toBeVisible();
    const status = page.getByText("Não participa", { exact: true });
    await expect(status).toBeVisible();
    // Muted, because red is for errors.
    await expect(status).not.toHaveClass(/text-danger/);
    await expect(page.getByText("Variações")).toHaveCount(0);
    await expect(page.getByText("Sem resposta ainda")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/recus|declin|não quero|quis participar/i, { useInnerText: true });
    await shot(page, "pessoa-nao-participa", info.project.name);
  });

  test("shows someone who hasn't answered, then someone who opened and stopped", async ({ page }, info) => {
    await logIn(page);
    const { eventId, personId } = await freshPerson("Firma 2026");
    await page.goto(`/eventos/${eventId}/pessoas/${personId}`);
    // Where they stand is now the invite's own status, and this person has no invite yet.
    await expect(page.getByText("Não enviado", { exact: true })).toBeVisible();
    await expect(page.getByText("Sem resposta ainda")).toBeVisible();
    await shot(page, "pessoa-sem-resposta", info.project.name);

    await sql`update people set opened_at = now() where id = ${personId}`;
    await page.reload();
    await expect(page.getByText("Abriu", { exact: true })).toBeVisible();
    await expect(page.getByText(/Abriu o formulário em/)).toBeVisible();
    await shot(page, "pessoa-abriu", info.project.name);
  });

  test("shows that the organization excluded someone, keeping their Answer", async ({ page }) => {
    await logIn(page);
    const { eventId, personId } = await seededPerson("Amigos da faculdade", "participating");
    await sql`update people set override = 'exclude' where id = ${personId}`;
    try {
      await page.goto(`/eventos/${eventId}/pessoas/${personId}`);
      await expect(page.getByText("Excluída pela organização")).toBeVisible();
      await expect(page.getByText("Inimigo Secreto")).toBeVisible();
    } finally {
      await sql`update people set override = null where id = ${personId}`;
    }
  });

  test("is a 404 through another Event, and for an ID that isn't a UUID", async ({ page }) => {
    await logIn(page);
    const { personId } = await seededPerson("Firma 2026", "participating");
    const { eventId: otherEvent } = await seededPerson("Amigos da faculdade", "participating");

    expect((await page.goto(`/eventos/${otherEvent}/pessoas/${personId}`))?.status()).toBe(404);
    expect((await page.goto(`/eventos/${otherEvent}/pessoas/outra-coisa`))?.status()).toBe(404);
  });

  test("is behind the admin key", async ({ page }) => {
    const { eventId, personId } = await seededPerson("Firma 2026", "participating");
    await page.goto(`/eventos/${eventId}/pessoas/${personId}`);
    await expect(page.getByLabel("Chave de acesso")).toBeVisible();
    await expect(page.getByText("Alergia a amendoim")).toHaveCount(0);
  });
});

test.describe("the simulator walk", () => {
  test.skip(!SIM_URL, "SIM_URL isn't set");

  async function openAs(page: Page, token: string) {
    await page.goto(SIM_URL!);
    await expect(page.locator("#lint")).toContainText("Passa no lint");
    await page.locator("#pessoa").selectOption(token);
    await page.getByRole("button", { name: "Abrir formulário" }).click();
  }

  const phone = (page: Page) => page.getByRole("region", { name: "Telefone" });

  test("resends an invite from the person's page, only after a confirm", async ({ page }) => {
    await logIn(page);
    const { eventId, personId } = await freshPerson("Firma 2026");
    const invites = () => sql`select id from outbox_messages where person_id = ${personId} and kind = 'invite'`;
    await page.goto(`/eventos/${eventId}/pessoas/${personId}`);

    const dialog = page.getByRole("alertdialog");
    await page.getByRole("button", { name: "Reenviar convite" }).click();
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toBeHidden();
    expect(await invites()).toHaveLength(0);

    await page.getByRole("button", { name: "Reenviar convite" }).click();
    await dialog.getByRole("button", { name: "Reenviar", exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(await invites()).toHaveLength(1);
    await expect(page.getByText("Não enviado", { exact: true })).toHaveCount(0);
  });

  test("a person walks the form, and their answers appear in the panel", async ({ page }, info) => {
    const { eventId, personId, token } = await freshPerson("Firma 2026");
    await openAs(page, token);
    await expect(phone(page).getByText("Pedro convidou você para este amigo secreto.")).toBeVisible();
    await shot(page, "simulador-nome", info.project.name);

    await phone(page).getByLabel("Nome completo").fill("Zeca Pagodinho");
    await phone(page).getByRole("button", { name: "Continuar" }).click();

    await phone(page).getByLabel("Inimigo Secreto").check();
    await shot(page, "simulador-variacoes", info.project.name);
    await phone(page).getByRole("button", { name: "Continuar" }).click();

    await phone(page).getByLabel("R$ 100 a R$ 200").check();
    await phone(page).getByRole("button", { name: "Continuar" }).click();

    await expect(phone(page).getByText("Seu nome e sua observação vão para quem tirar você no sorteio.")).toBeVisible();
    await phone(page).getByLabel("Observação").fill("Gosto de samba");
    await shot(page, "simulador-obs", info.project.name);
    await phone(page).getByRole("button", { name: "Enviar resposta" }).click();

    await expect(phone(page).getByText("Formulário encerrado.")).toBeVisible();
    await expect(page.locator("#problemas")).toHaveText("Nenhum.");

    await logIn(page);
    await page.goto(`/eventos/${eventId}/pessoas/${personId}`);
    await expect(page.getByRole("heading", { name: "Zeca Pagodinho" })).toBeVisible();
    await expect(page.getByText("Respondeu", { exact: true })).toBeVisible();
    await expect(page.getByText("Inimigo Secreto")).toBeVisible();
    await expect(page.getByText("R$ 100 a R$ 200")).toBeVisible();
    await expect(page.getByText("Gosto de samba")).toBeVisible();

    const [captured] = await sql<{ wa_id: string | null; profile_name: string | null }[]>`
      select wa_id, profile_name from people where id = ${personId}`;
    expect(captured.wa_id).toBeTruthy();
    expect(captured.profile_name).toBeTruthy();
  });

  test("the health check keeps the screen, and a replayed nfm_reply changes nothing", async ({ page }) => {
    const { personId, token } = await freshPerson("Firma 2026");
    await openAs(page, token);
    // Otherwise INIT, which waits on the Event's lock, can land after the ping and replace its log entry.
    await expect(phone(page).getByLabel("Nome completo")).toBeVisible();
    await page.getByRole("button", { name: "Verificar endpoint" }).click();
    await expect(page.locator("#log")).toContainText("ping: HTTP 200");
    await expect(phone(page).getByLabel("Nome completo")).toBeVisible();

    await phone(page).getByLabel("Nome completo").fill("Quem Repete");
    await phone(page).getByRole("button", { name: "Continuar" }).click();
    await phone(page).getByLabel("Inimigo Secreto").check();
    await phone(page).getByRole("button", { name: "Continuar" }).click();
    await phone(page).getByLabel("R$ 100 a R$ 200").check();
    await phone(page).getByRole("button", { name: "Continuar" }).click();
    await phone(page).getByRole("button", { name: "Enviar resposta" }).click();
    await expect(phone(page).getByText("Formulário encerrado.")).toBeVisible();

    await page.getByRole("button", { name: "Repetir nfm_reply" }).click();
    await expect(page.locator("#problemas")).toHaveText("Nenhum.");
    const [person] = await sql<{ answer_status: string; wa_id: string | null }[]>`
      select answer_status, wa_id from people where id = ${personId}`;
    expect(person.answer_status).toBe("participating");
    expect(person.wa_id).toBeTruthy();
  });

  test("a closed form shows the entry notice at INIT", async ({ page }, info) => {
    const { token } = await seededPerson("Amigos da faculdade", "none");
    await openAs(page, token);
    await expect(phone(page).getByRole("heading", { name: "Respostas encerradas" })).toBeVisible();
    await expect(page.locator("#problemas")).toHaveText("Nenhum.");
    await shot(page, "simulador-aviso", info.project.name);
  });

  test("with INIT off, a form closed mid-walk shows the notice at the next step", async ({ page }) => {
    const { eventId, token } = await freshPerson("Firma 2026");
    await openAs(page, token);
    await phone(page).getByLabel("Nome completo").fill("Quem Volta");
    await phone(page).getByRole("button", { name: "Continuar" }).click();
    await expect(phone(page).getByLabel("Amigolate")).toBeVisible();

    await sql`update events set stage = 'closed' where id = ${eventId}`;
    try {
      await page.getByLabel("INIT ao reabrir").uncheck();
      await page.getByRole("button", { name: "Abrir formulário" }).click();
      await expect(phone(page).getByLabel("Amigolate")).toBeVisible();

      await phone(page).getByLabel("Amigolate").check();
      await phone(page).getByRole("button", { name: "Continuar" }).click();
      await expect(phone(page).getByRole("heading", { name: "Respostas encerradas" })).toBeVisible();
      await expect(page.locator("#problemas")).toHaveText("Nenhum.");
    } finally {
      await sql`update events set stage = 'collecting' where id = ${eventId}`;
    }
  });
});
