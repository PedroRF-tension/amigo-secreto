import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";

const KEY = process.env.ADMIN_KEY ?? "";
const sql = postgres(process.env.DATABASE_URL ?? "", { max: 2, onnotice: () => {} });

/** Waits for HeroUI's entrance animations before the screenshot. */
async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/setup-${name}.png`, fullPage: true });
}

/** A name no earlier run or project used, so tests don't trip over each other's Events. */
const unique = (label: string) => `${label} ${Date.now().toString(36)}`;

/** In the seed's range, which no real phone has, so nothing here can ever message anyone. */
let phoneSeed = Date.now() % 10_000;
function testPhone(): string {
  phoneSeed = (phoneSeed + 1) % 10_000;
  return `48 99000-${String(phoneSeed).padStart(4, "0")}`;
}

async function draftEvent(name: string, stage: "draft" | "collecting" = "draft"): Promise<string> {
  const [event] = await sql<{ id: string }[]>`
    insert into events (name, organizer_name, stage, invites_sent_at)
    values (${name}, 'Pedro', ${stage}, ${stage === "draft" ? null : new Date()})
    returning id`;
  await sql`insert into variations (event_id, label, position) values (${event.id}, 'Amigo Secreto', 0)`;
  await sql`insert into price_ranges (event_id, label, position) values (${event.id}, 'Até R$ 50', 0)`;
  return event.id;
}

async function openSettings(page: Page, eventId: string) {
  await page.goto(`/eventos/${eventId}`);
  await page.getByRole("tab", { name: "Ajustes" }).click();
}

async function openAddPeople(page: Page) {
  await page.getByRole("button", { name: "Adicionar pessoas" }).click();
}

async function datetimeLocal(page: Page, label: string, value: string) {
  await page.getByLabel(label).fill(value);
}

/** Taps the visible row, as a person does. The real input is hidden, so checking it directly proves nothing. */
async function tapAutoDraw(page: Page) {
  await page.locator("label").filter({ hasText: "Sorteio automático" }).click();
}

test.afterAll(async () => {
  await sql.end();
});

test.beforeEach(async ({ page }) => {
  // Every test signs in, which would otherwise trip the key's limit of 5 tries in 15 minutes.
  await sql`truncate rate_limits`;
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
});

test("creates an Event through the wizard", async ({ page }, info) => {
  const name = unique("Natal");
  await page.goto("/");
  const newEvent = page.getByRole("link", { name: "Novo evento" });
  if (await newEvent.count()) await newEvent.click();
  else await page.goto("/eventos/novo");
  await expect(page.getByRole("heading", { name: "Novo evento" })).toBeVisible();

  // Step 1: nothing moves on without the names.
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByText("Dê um nome ao evento.")).toBeVisible();
  await expect(page.getByText("Diga quem está organizando.")).toBeVisible();
  await shot(page, "wizard-1-erro", info.project.name);
  await page.getByLabel("Nome do evento").fill(name);
  await page.getByLabel("Organização").fill("Pedro");
  await shot(page, "wizard-1", info.project.name);
  await page.getByRole("button", { name: "Continuar" }).click();

  // Step 2: at least one Variation, no repeats, nothing reserved.
  await expect(page.getByRole("heading", { name: "Variações" })).toBeVisible();
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByText("Adicione pelo menos uma variação.")).toBeVisible();
  await page.getByLabel("Variação 1").fill("Amigo Secreto");
  await page.getByRole("button", { name: "Adicionar variação" }).click();
  await page.getByLabel("Variação 2").fill("amigo secreto");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByText('"amigo secreto" já está na lista.')).toBeVisible();
  await page.getByLabel("Variação 2").fill("Inimigo Secreto");
  await expect(page.getByLabel("Variação 1")).toHaveAttribute("maxlength", "30");
  await shot(page, "wizard-2", info.project.name);
  await page.getByRole("button", { name: "Continuar" }).click();

  // Step 3: Price Ranges out of order get a warning that fixing the order clears.
  await expect(page.getByRole("heading", { name: "Faixas de preço" })).toBeVisible();
  await page.getByLabel("Faixa 1").fill("R$ 100 a R$ 200");
  await page.getByRole("button", { name: "Adicionar faixa" }).click();
  await page.getByLabel("Faixa 2").fill("Até R$ 50");
  await expect(page.getByText("Parece fora de ordem")).toBeVisible();
  await shot(page, "wizard-3-fora-de-ordem", info.project.name);
  await page.getByRole("button", { name: "Subir" }).last().click();
  await expect(page.getByText("Parece fora de ordem")).toBeHidden();
  await expect(page.getByLabel("Faixa 1")).toHaveValue("Até R$ 50");
  await shot(page, "wizard-3", info.project.name);
  await page.getByRole("button", { name: "Continuar" }).click();

  // Step 4: auto-draw needs a deadline, and a past deadline doesn't pass.
  await expect(page.getByRole("heading", { name: "Tem prazo para responder?" })).toBeVisible();
  const autoDraw = page.getByRole("switch", { name: "Sorteio automático" });
  await expect(autoDraw).toBeDisabled();
  await shot(page, "wizard-4-sem-prazo", info.project.name);
  await datetimeLocal(page, "Prazo para responder", "2020-01-01T10:00");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByText("O prazo precisa estar no futuro.")).toBeVisible();
  await datetimeLocal(page, "Prazo para responder", "2099-12-20T18:30");
  await expect(autoDraw).toBeEnabled();
  await tapAutoDraw(page);
  await expect(autoDraw).toBeChecked();
  await shot(page, "wizard-4", info.project.name);
  await page.getByRole("button", { name: "Continuar" }).click();

  // Step 5: the review shows what's about to be created.
  await expect(page.getByRole("heading", { name: "Tudo certo?" })).toBeVisible();
  await expect(page.getByText("20/12, 18:30")).toBeVisible();
  await shot(page, "wizard-5", info.project.name);
  await page.getByRole("button", { name: "Criar evento" }).click();

  await expect(page).toHaveURL(/\/eventos\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await shot(page, "criado", info.project.name);

  const [event] = await sql`select stage, auto_draw, deadline_at from events where name = ${name}`;
  expect(event.stage).toBe("draft");
  expect(event.auto_draw).toBe(true);
  expect(new Date(event.deadline_at).toISOString()).toBe("2099-12-20T21:30:00.000Z");
  const ranges = await sql`
    select p.label from price_ranges p join events e on e.id = p.event_id
    where e.name = ${name} order by p.position`;
  expect(ranges.map((r) => r.label)).toEqual(["Até R$ 50", "R$ 100 a R$ 200"]);
});

test("the stepper can go back, and can't skip a step with a problem", async ({ page }) => {
  await page.goto("/eventos/novo");
  await page.getByLabel("Nome do evento").fill("Natal");
  await page.getByLabel("Organização").fill("Pedro");
  await page.getByRole("button", { name: "Continuar" }).click();
  await expect(page.getByRole("heading", { name: "Variações" })).toBeVisible();

  await page.getByRole("listitem").filter({ hasText: "Revisão" }).getByRole("button").click();
  await expect(page.getByRole("heading", { name: "Variações" })).toBeVisible();
  await expect(page.getByText("Adicione pelo menos uma variação.")).toBeVisible();

  await page.getByRole("button", { name: "Voltar" }).click();
  await expect(page.getByLabel("Nome do evento")).toHaveValue("Natal");
});

test("everything is editable before invites go out", async ({ page }, info) => {
  const id = await draftEvent(unique("Rascunho"));
  await openSettings(page, id);
  await shot(page, "ajustes-rascunho", info.project.name);

  const renamed = unique("Renomeado");
  await page.getByLabel("Nome do evento").fill(renamed);
  await page.getByLabel("Organização").fill("Ana");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

  await datetimeLocal(page, "Prazo para responder", "2099-12-20T18:30");
  await tapAutoDraw(page);
  await page.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(page.getByText("Salvo.").first()).toBeVisible();

  const variations = page.getByRole("list", { name: "Variações" });
  await page.getByLabel("Nova variação").fill("Inimigo Secreto");
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(variations.getByText("Inimigo Secreto")).toBeVisible();

  await page.getByRole("button", { name: "Renomear Inimigo Secreto" }).click();
  await page.getByLabel("Novo título de Inimigo Secreto").fill("Amigolate");
  await shot(page, "ajustes-renomeando", info.project.name);
  await variations.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(variations.getByText("Amigolate")).toBeVisible();

  await page.getByRole("button", { name: "Remover Amigo Secreto" }).click();
  await expect(variations.getByText("Amigo Secreto")).toBeHidden();
  await expect(page.getByRole("button", { name: "Remover Amigolate" })).toBeDisabled();

  await page.reload();
  await page.getByRole("tab", { name: "Ajustes" }).click();
  await expect(page.getByLabel("Prazo para responder")).toHaveValue("2099-12-20T18:30");
  await expect(page.getByRole("switch", { name: "Sorteio automático" })).toBeChecked();
  await expect(page.getByRole("list", { name: "Variações" }).getByText("Amigolate")).toBeVisible();
});

test("after invites, the deadline and options change but the rest doesn't", async ({ page }, info) => {
  const name = unique("Em andamento");
  const id = await draftEvent(name, "collecting");
  await sql`update events set deadline_at = '2099-12-20T21:30:00Z', auto_draw = true where id = ${id}`;
  const [variation] = await sql<{ id: string }[]>`select id from variations where event_id = ${id}`;
  await sql`insert into variations (event_id, label, position) values (${id}, 'Sem votos', 1)`;
  for (const [index, status] of ["participating", "none"].entries()) {
    const phone = `554899000${String(Date.now() % 1_000).padStart(3, "0")}${index}`;
    const [person] = await sql<{ id: string }[]>`
      insert into people (event_id, phone, phone_key, flow_token, consent_at, answer_status)
      values (${id}, ${phone}, ${`5548${phone.slice(-8)}`}, ${`t-${id}-${index}`}, now(), ${status}::answer_status)
      returning id`;
    if (status === "participating") {
      await sql`insert into variation_votes (person_id, variation_id) values (${person.id}, ${variation.id})`;
    }
  }

  await openSettings(page, id);

  // The names are locked, and auto-draw can't be touched.
  await expect(page.getByLabel("Nome do evento")).toHaveCount(0);
  await expect(page.getByText("Os convites já levam esses nomes")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Sorteio automático" })).toBeDisabled();

  // An option with votes can't go, one without can.
  await expect(page.getByRole("button", { name: "Remover Amigo Secreto" })).toBeDisabled();
  await expect(page.getByText("1 voto", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Remover Sem votos" }).click();
  await expect(page.getByRole("button", { name: "Remover Sem votos" })).toBeHidden();

  // Adding warns how many can't tick it.
  await expect(page.getByText("já respondeu")).toBeHidden();
  await page.getByLabel("Nova variação").fill("Amigolate");
  await expect(page.getByText("1 pessoa já respondeu e não vai poder marcar esta opção")).toBeVisible();
  await shot(page, "ajustes-depois-do-envio", info.project.name);
  await page.getByRole("button", { name: "Adicionar" }).first().click();
  await expect(page.getByRole("list", { name: "Variações" }).getByText("Amigolate")).toBeVisible();

  // Renaming stays open, even for the option with votes.
  await page.getByRole("button", { name: "Renomear Amigo Secreto" }).click();
  await page.getByLabel("Novo título de Amigo Secreto").fill("Amigo Oculto");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByRole("list", { name: "Variações" }).getByText("Amigo Oculto")).toBeVisible();

  // Clearing the deadline turns auto-draw off, and a new deadline can still be saved afterwards.
  await page.getByLabel("Prazo para responder").fill("");
  await expect(page.getByText("o sorteio automático é desligado ao salvar")).toBeVisible();
  await page.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(page.getByText("Salvo.")).toBeVisible();
  await datetimeLocal(page, "Prazo para responder", "2099-11-01T09:00");
  await page.getByRole("button", { name: "Salvar prazo" }).click();
  await expect(page.getByText("Salvo.")).toBeVisible();
  await expect(page.getByText("o sorteio automático não muda")).toBeHidden();

  const [event] = await sql`select deadline_at, auto_draw from events where id = ${id}`;
  expect(event.auto_draw).toBe(false);
  expect(new Date(event.deadline_at).toISOString()).toBe("2099-11-01T12:00:00.000Z");
});

test("nothing about the options can change after the draw", async ({ page }, info) => {
  const id = await draftEvent(unique("Sorteado"));
  await sql`update events set stage = 'drawn', invites_sent_at = now(), drawn_at = now() where id = ${id}`;
  await openSettings(page, id);

  await expect(page.getByRole("list", { name: "Variações" }).getByText("Amigo Secreto")).toBeVisible();
  await expect(page.getByLabel("Nova variação")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Renomear|Remover/ })).toHaveCount(0);
  await shot(page, "ajustes-sorteado", info.project.name);

  await page.getByRole("tab", { name: "Pessoas" }).click();
  await expect(page.getByRole("button", { name: "Adicionar pessoas" })).toHaveCount(0);
  await expect(page.getByLabel("Números")).toHaveCount(0);
});

test("pasting people reports what it couldn't add and requires consent", async ({ page, context }, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const name = unique("Convidados");
  const id = await draftEvent(name);
  await page.goto(`/eventos/${id}`);

  const ana = testPhone();
  const anaWithout9th = ana.replace("48 9", "48 ");
  const bruno = testPhone();
  await shot(page, "pessoas-vazio", info.project.name);

  await openAddPeople(page);
  await page.getByLabel("Números").fill(`Ana Souza, ${ana}\n${bruno}\nnão é um número\n123\n${anaWithout9th}`);
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(page.getByText("Confirme antes de adicionar.")).toBeVisible();
  const before = await sql`select id from people where event_id = ${id}`;
  expect(before).toHaveLength(0);
  await shot(page, "pessoas-sem-consentimento", info.project.name);

  await page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" }).check({ force: true });
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();

  await expect(page.getByText("2 pessoas adicionadas.")).toBeVisible();
  await expect(page.getByText("Não deu para ler")).toBeVisible();
  await expect(page.getByText("não é um número (Sem número)")).toBeVisible();
  await expect(page.getByText("123 (Número inválido)")).toBeVisible();
  await expect(page.getByText("Já estavam na lista")).toBeVisible();
  await expect(page.getByLabel("Números")).toHaveValue("não é um número\n123");
  await expect(page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" })).not.toBeChecked();
  await shot(page, "pessoas-relatorio", info.project.name);

  // The heads-up names the Event and can be copied.
  await page.getByRole("button", { name: "Aviso para o grupo" }).click();
  await page.getByRole("button", { name: "Copiar aviso" }).click();
  await expect(page.getByRole("button", { name: "Copiado" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(name);
  await shot(page, "pessoas-aviso", info.project.name);

  // The page behind an open dialog is hidden from the row query, so it closes first.
  await page.getByRole("button", { name: "Concluir" }).click();
  await expect(page.getByRole("row", { name: /Ana Souza/ })).toBeVisible();

  const saved = await sql`select phone, panel_name from people where event_id = ${id} order by created_at`;
  expect(saved).toHaveLength(2);
  expect(saved[0].panel_name).toBe("Ana Souza");
  expect(await sql`select id from outbox_messages where event_id = ${id}`).toHaveLength(0);

  // Page data never carries the secret token that identifies a person in the Flow.
  const tokens = await sql<{ flow_token: string }[]>`select flow_token from people where event_id = ${id}`;
  const html = await page.content();
  for (const { flow_token } of tokens) expect(html).not.toContain(flow_token);
});

test("someone added while collecting gets an invite in the outbox", async ({ page }, info) => {
  const id = await draftEvent(unique("Aberto"), "collecting");
  await page.goto(`/eventos/${id}`);
  await openAddPeople(page);
  await page.getByLabel("Números").fill(testPhone());
  await expect(page.getByText("elas recebem o convite em seguida")).toBeVisible();
  await page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" }).check({ force: true });
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();

  // Everything went in, so the dialog closes and the confirmation outlives it.
  await expect(page.getByText("1 pessoa adicionada. O convite já está na fila.")).toBeVisible();
  await expect(page.getByRole("dialog")).toBeHidden();
  await shot(page, "pessoas-convite-na-fila", info.project.name);
  // Not its state: with WhatsApp configured, the worker may already have sent it.
  const invites = await sql`select kind from outbox_messages where event_id = ${id}`;
  expect(invites).toEqual([{ kind: "invite" }]);
});

test("the admin corrects a name and removes someone who hasn't answered", async ({ page }, info) => {
  const id = await draftEvent(unique("Pessoas"));
  await page.goto(`/eventos/${id}`);
  await openAddPeople(page);
  await page.getByLabel("Números").fill(`Ana, ${testPhone()}`);
  await page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" }).check({ force: true });
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();

  await page.getByRole("row", { name: /Ana/ }).click();
  await expect(page.getByRole("heading", { name: "Ana" })).toBeVisible();
  await shot(page, "pessoa", info.project.name);

  await page.getByLabel("Nome").fill("Ana Souza");
  await page.getByRole("button", { name: "Salvar nome" }).click();
  await expect(page.getByRole("heading", { name: "Ana Souza" })).toBeVisible();

  await page.getByRole("button", { name: "Remover do evento" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await shot(page, "pessoa-remover", info.project.name);
  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  expect(await sql`select id from people where event_id = ${id}`).toHaveLength(1);

  await page.getByRole("button", { name: "Remover do evento" }).click();
  await page.getByRole("button", { name: "Remover", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${id}$`));
  await expect(page.getByText("Ninguém por aqui ainda")).toBeVisible();
  expect(await sql`select id from people where event_id = ${id}`).toHaveLength(0);
});

test("someone who already answered can't be removed", async ({ page }, info) => {
  const id = await draftEvent(unique("Respondeu"), "collecting");
  const [person] = await sql<{ id: string }[]>`
    insert into people (event_id, phone, phone_key, flow_token, consent_at, answer_status, full_name)
    values (${id}, '5548990009999', '554890009999', ${`t-${id}`}, now(), 'participating', 'Bruno Lima')
    returning id`;

  await page.goto(`/eventos/${id}/pessoas/${person.id}`);
  await expect(page.getByRole("heading", { name: "Bruno Lima" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Remover do evento" })).toHaveCount(0);
  await expect(page.getByText("já respondeu")).toBeVisible();
  await shot(page, "pessoa-respondeu", info.project.name);
});

test("a person's page doesn't open through another Event", async ({ page }) => {
  const one = await draftEvent(unique("Um"));
  const two = await draftEvent(unique("Dois"));
  const [person] = await sql<{ id: string }[]>`
    insert into people (event_id, phone, phone_key, flow_token, consent_at)
    values (${one}, '5548990008888', '554890008888', ${`t-${one}`}, now())
    returning id`;

  const response = await page.goto(`/eventos/${two}/pessoas/${person.id}`);
  expect(response?.status()).toBe(404);
});

test("the longest titles fit a small phone without sideways scrolling", async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const noOverflow = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await page.goto("/eventos/novo");
  await noOverflow();
  await page.getByLabel("Nome do evento").fill("Natal");
  await page.getByLabel("Organização").fill("Pedro");
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Variação 1").fill("V".repeat(30));
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Faixa 1").fill("P".repeat(30));
  await noOverflow();
  await shot(page, "pequeno-faixas", info.project.name);

  const id = await draftEvent(unique("N".repeat(40)));
  await sql`update variations set label = ${"V".repeat(30)} where event_id = ${id}`;
  await sql`update price_ranges set label = ${"P".repeat(30)} where event_id = ${id}`;
  await page.goto(`/eventos/${id}`);
  await noOverflow();
  await shot(page, "pequeno-pessoas", info.project.name);
  await page.getByRole("tab", { name: "Ajustes" }).click();
  await expect(page.getByRole("button", { name: "Excluir evento" })).toBeVisible();
  await noOverflow();
  await shot(page, "pequeno-ajustes", info.project.name);

  const [person] = await sql<{ id: string }[]>`
    insert into people (event_id, phone, phone_key, flow_token, consent_at, panel_name)
    values (${id}, '5548990006666', '554890006666', ${`t-${id}`}, now(), ${"A".repeat(80)})
    returning id`;
  await page.goto(`/eventos/${id}/pessoas/${person.id}`);
  await noOverflow();
  await shot(page, "pequeno-pessoa", info.project.name);
});

test("deleting an Event asks first, then removes all its data", async ({ page }, info) => {
  const name = unique("Para excluir");
  const id = await draftEvent(name, "collecting");
  await sql`
    insert into people (event_id, phone, phone_key, flow_token, consent_at)
    values (${id}, '5548990007777', '554890007777', ${`t-${id}`}, now())`;

  await openSettings(page, id);
  await page.getByRole("button", { name: "Excluir evento" }).click();
  await expect(page.getByRole("alertdialog").getByText(name)).toBeVisible();
  await shot(page, "excluir", info.project.name);

  await page.getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  expect(await sql`select id from events where id = ${id}`).toHaveLength(1);

  await page.getByRole("button", { name: "Excluir evento" }).click();
  await page.getByRole("button", { name: "Excluir", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
  expect(await sql`select id from events where id = ${id}`).toHaveLength(0);
  expect(await sql`select id from people where event_id = ${id}`).toHaveLength(0);
});
