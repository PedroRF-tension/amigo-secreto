import { expect, test, type Locator, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { renderTemplate, type TemplateMessage } from "../../src/whatsapp/templates";
import { chainOf, deleteEvent, logIn, updatesOf } from "./helpers/draw-event";

/**
 * The rehearsal: one Event from the wizard to a chain repair, tapped through like the admin would and
 * answered through the Flow simulator, with Meta's failures injected at each stage. Nothing here is seeded,
 * and nothing is written to the database except what the test reads back. `npm run rehearsal` runs this
 * against the production image.
 */
const SIM = process.env.SIM_CONTROL_URL ?? "";
const FLOW = process.env.SIM_URL ?? "";

test.skip(!SIM || !FLOW, "needs both simulators: set SIM_CONTROL_URL and SIM_URL");

const EVENT = "Confraternização da Família Araújo";
const AMIGO = "Amigo Secreto";
const INIMIGO = "Inimigo Secreto";
const CHEAP = "Até R$ 50";
const DEAR = "R$ 50 a R$ 100";

interface Member {
  name: string;
  line: string;
  phone: string;
}

/** In the seed's range, which no real phone has. */
let nextNumber = 1000 + Math.floor(Math.random() * 8000);
function member(name: string): Member {
  nextNumber += 1;
  return { name, line: `${name}, 48 99002-${nextNumber}`, phone: `554899002${nextNumber}` };
}

let eventId: string | null = null;
let pageErrors: string[];

test.beforeEach(async ({ page }) => {
  eventId = null;
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await fetch(`${SIM}/__sim/reset`, { method: "POST" });
  await db().delete(schema.systemFlags).where(eq(schema.systemFlags.key, "messaging_paused"));
  await logIn(page);
});

test.afterEach(async () => {
  if (eventId) await deleteEvent(eventId);
  expect(pageErrors).toEqual([]);
});

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/ensaio-${name}.png`, fullPage: true });
}

async function fault(scenario: string, person: Member) {
  const response = await fetch(`${SIM}/__sim/script`, {
    method: "POST",
    body: JSON.stringify({ scenario, to: person.phone }),
  });
  expect(response.ok).toBe(true);
}

interface SimSend {
  to: string;
  wamid: string | null;
  template: TemplateMessage;
}

const accepted = async () =>
  ((await (await fetch(`${SIM}/__sim/sends`)).json()) as SimSend[]).filter((send) => send.wamid);
const inbox = async (person: Member) =>
  (await accepted()).filter((send) => send.to === person.phone).map((send) => renderTemplate(send.template));

async function createThroughWizard(page: Page) {
  await page.goto("/");
  await page.getByRole("link", { name: "Novo evento" }).click();
  await page.getByLabel("Nome do evento").fill(EVENT);
  await page.getByLabel("Organização").fill("Conceição");
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Variação 1").fill(AMIGO);
  await page.getByRole("button", { name: "Adicionar variação" }).click();
  await page.getByLabel("Variação 2").fill(INIMIGO);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByLabel("Faixa 1").fill(CHEAP);
  await page.getByRole("button", { name: "Adicionar faixa" }).click();
  await page.getByLabel("Faixa 2").fill(DEAR);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.getByRole("button", { name: "Criar evento" }).click();
  await page.waitForURL(/\/eventos\/[0-9a-f-]{36}$/);
  eventId = page.url().split("/").at(-1) as string;
  await expect(page.getByRole("heading", { name: EVENT })).toBeVisible();
}

async function addPeople(page: Page, lines: string[]) {
  const numbers = page.getByLabel("Números");
  if (!(await numbers.isVisible())) await page.getByRole("button", { name: "Adicionar pessoas" }).click();
  await numbers.fill(lines.join("\n"));
  await page.getByRole("checkbox", { name: "Essas pessoas concordaram em participar" }).check({ force: true });
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await expect(page.getByText(/adicionadas?\./)).toBeVisible();
}

const tokenOf = async (person: Member) => {
  const [row] = await db()
    .select({ token: schema.people.flowToken })
    .from(schema.people)
    .where(and(eq(schema.people.eventId, eventId as string), eq(schema.people.phone, person.phone)));
  return row.token;
};

const idOf = async (person: Member) => {
  const [row] = await db()
    .select({ id: schema.people.id })
    .from(schema.people)
    .where(and(eq(schema.people.eventId, eventId as string), eq(schema.people.phone, person.phone)));
  return row.id;
};

/** A phone of its own, at the same viewport, while the admin's page keeps polling. */
async function openForm(page: Page, person: Member): Promise<Page> {
  const phone = await page.context().newPage();
  await phone.goto(FLOW);
  await expect(phone.locator("#lint")).toContainText("Passa no lint");
  await phone.locator("#pessoa").selectOption(await tokenOf(person));
  await phone.getByRole("button", { name: "Abrir formulário" }).click();
  return phone;
}

const screenOf = (phone: Page) => phone.getByRole("region", { name: "Telefone" });
const closePhone = (phone: Page) => phone.close();

async function answerForm(page: Page, person: Member, answer: { ticks: string[]; price: string; observation?: string }) {
  const phone = await openForm(page, person);
  const screen = screenOf(phone);
  await screen.getByLabel("Nome completo").fill(person.name);
  await screen.getByRole("button", { name: "Continuar" }).click();
  for (const tick of answer.ticks) await screen.getByLabel(tick).check();
  await screen.getByRole("button", { name: "Continuar" }).click();
  await screen.getByLabel(answer.price).check();
  await screen.getByRole("button", { name: "Continuar" }).click();
  if (answer.observation) await screen.getByLabel("Observação").fill(answer.observation);
  await screen.getByRole("button", { name: "Enviar resposta" }).click();
  await expect(screen.getByText("Formulário encerrado.")).toBeVisible();
  await expect(phone.locator("#problemas")).toHaveText("Nenhum.");
  await closePhone(phone);
}

const LIVE = { timeout: 45_000 };

const personRow = (page: Page, name: string): Locator => page.getByRole("row", { name: new RegExp(name) });
const tabPanel = (page: Page) => page.getByRole("tabpanel");
const listRow = (page: Page, name: string): Locator => tabPanel(page).getByRole("listitem").filter({ hasText: name });
const region = (page: Page, name: "Variação" | "Faixa de preço") => page.getByRole("region", { name });
const tab = (page: Page, name: string) => page.getByRole("tab", { name }).click();

async function closeForm(page: Page) {
  await page.getByRole("button", { name: "Fechar formulário" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reabrir formulário" })).toBeVisible();
}

async function tapThroughDialog(page: Page, opener: string, confirm: string) {
  await page.getByRole("button", { name: opener, exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: confirm, exact: true }).click();
}

test("a whole Event, from the wizard to a chain repair, with faults at every stage", async ({ page }, info) => {
  test.setTimeout(420_000);
  const project = info.project.name;

  const ana = member("Ana Conceição");
  const joao = member("João Araújo");
  const maria = member("Maria Antônia de Albuquerque Cavalcanti Bragança e Orléans");
  const caio = member("Caio Ximenes");
  const lucia = member("Lúcia Côrtes");
  const tiago = member("Tiago Sá");
  const rene = member("Renê Brandão");
  const bia = member("Bia Magalhães");
  const noName: Member = { ...member("Tia Rosa"), line: "" };
  const noNameRow = `99002-${noName.phone.slice(-4)}`;
  noName.line = `48 ${noNameRow}`;
  const ze = member("Zé Gonçalves");

  // Create.
  await createThroughWizard(page);
  await addPeople(page, [ana, joao, maria, caio, lucia, tiago, rene, bia, noName].map((person) => person.line));
  await expect(personRow(page, ana.name)).toBeVisible();
  await expect(page.getByText("9 pessoas, convite ainda não enviado")).toBeVisible();
  await shot(page, "1-rascunho", project);

  // Invite, with one failure of each kind Meta has.
  await fault("duplicates", ana);
  await fault("reordered", joao);
  await fault("status_before_response", maria);
  await fault("skipped_delivered", caio);
  await fault("pair_rate_131056", lucia);
  await fault("server_error_5xx", tiago);
  await fault("undeliverable_131026", rene);
  await fault("flow_throttled_132069", bia);
  await tapThroughDialog(page, "Enviar formulário", "Enviar");

  // A blocked Flow pauses everything, and nobody's row takes the blame.
  await expect(page.getByText("Envios pausados")).toBeVisible(LIVE);
  await expect(page.getByText("A Meta bloqueou ou limitou o formulário.")).toBeVisible();
  await expect(personRow(page, bia.name)).toContainText("Na fila");
  await shot(page, "2-envios-pausados", project);
  await page.getByRole("button", { name: "Retomar envios" }).click();
  await expect(page.getByText("Envios pausados")).toBeHidden(LIVE);

  for (const person of [ana, joao, maria, caio, lucia, tiago, bia, noName]) {
    await expect(personRow(page, person === noName ? noNameRow : person.name)).toContainText("Lido", LIVE);
  }
  await expect(personRow(page, rene.name)).toContainText("Falhou", LIVE);
  await expect(personRow(page, rene.name)).toContainText("Não foi possível entregar");
  await shot(page, "3-convites-entregues", project);

  // Retried faults went out again, and nothing else did.
  const invitesTo = async (person: Member) => (await inbox(person)).length;
  for (const person of [ana, joao, maria, caio, tiago, rene, noName]) expect(await invitesTo(person), person.name).toBe(1);
  for (const person of [lucia, bia]) expect(await invitesTo(person), person.name).toBe(2);

  // Answer, through the real Flow endpoint: a tie, and someone who stops halfway.
  await answerForm(page, ana, { ticks: [AMIGO, INIMIGO], price: CHEAP, observation: "Alergia a amendoim e camarão" });
  await answerForm(page, joao, { ticks: [AMIGO], price: CHEAP });
  await answerForm(page, maria, {
    ticks: [INIMIGO],
    price: DEAR,
    observation: "Prefiro livros de poesia, chocolate amargo e nada de perfume, por causa da minha rinite.",
  });
  await answerForm(page, caio, { ticks: [INIMIGO], price: DEAR });
  await answerForm(page, lucia, { ticks: [AMIGO], price: CHEAP });
  await closePhone(await openForm(page, bia));

  await expect(personRow(page, ana.name)).toContainText("Respondeu", LIVE);

  // Whoever answered hears it was received, once, and whoever only opened the form hears nothing.
  const confirmationsTo = async (person: Member) =>
    ((await (await fetch(`${SIM}/__sim/courtesy`)).json()) as { texts: { to: string; body: string }[] }).texts.filter(
      (text) => text.to === person.phone,
    );
  for (const person of [ana, joao, maria, caio, lucia]) {
    await expect.poll(async () => (await confirmationsTo(person)).length, LIVE).toBe(1);
  }
  expect((await confirmationsTo(ana))[0].body).toContain(EVENT);
  expect(await confirmationsTo(bia)).toEqual([]);

  await expect(personRow(page, bia.name)).toContainText("Abriu", LIVE);
  await shot(page, "4-respostas", project);

  // Close, and the Tally exposes the tie.
  await closeForm(page);
  await expect(region(page, "Variação").getByText("Escolha uma das opções empatadas")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sortear", exact: true })).toBeDisabled();
  await shot(page, "5-empate", project);
  await region(page, "Variação").getByText(AMIGO).click();
  await expect(region(page, "Variação").getByText("Sua escolha")).toBeVisible();

  // A closed form says so, and reopening brings the same old button back.
  const closedPhone = await openForm(page, bia);
  await expect(screenOf(closedPhone).getByRole("heading", { name: "Respostas encerradas" })).toBeVisible();
  await closePhone(closedPhone);

  await page.getByRole("button", { name: "Reabrir formulário" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reabrir", exact: true }).click();
  await expect(page.getByRole("button", { name: "Fechar formulário" })).toBeVisible();
  const reopenedPhone = await openForm(page, bia);
  await expect(screenOf(reopenedPhone).getByLabel("Nome completo")).toBeVisible();
  await closePhone(reopenedPhone);

  // Someone added now is invited at once, and their answer breaks the tie against the admin's pick.
  await tab(page, "Pessoas");
  await addPeople(page, [ze.line]);
  await expect(personRow(page, ze.name)).toContainText("Lido", LIVE);
  await answerForm(page, ze, { ticks: [INIMIGO], price: DEAR });
  await expect(personRow(page, ze.name)).toContainText("Respondeu", LIVE);

  // A reminder fails again for Renê, and a resend to him alone gets through.
  await page.waitForTimeout(6_500);
  await fault("undeliverable_131026", rene);
  await expect(page.getByText("4 pessoas pendentes")).toBeVisible();
  await tapThroughDialog(page, "Lembrar pendentes", "Lembrar");
  await expect.poll(() => invitesTo(rene), LIVE).toBe(2);
  await expect(personRow(page, rene.name)).toContainText("Falhou", LIVE);
  await page.waitForTimeout(6_500);
  await fault("never_read", rene);
  await personRow(page, rene.name).locator(".list-view__selection-cell").click();
  await expect(page.getByRole("toolbar")).toBeVisible();
  await shot(page, "6-reenviar", project);
  await page.getByRole("button", { name: "Reenviar convite" }).click();
  await expect(personRow(page, rene.name)).toContainText("Entregue", LIVE);
  expect(await invitesTo(rene)).toBe(3);

  // Review: the pick now disagrees with the count, so it goes back to the Tally.
  await closeForm(page);
  await expect(region(page, "Variação").getByText("Sua escolha difere da apuração")).toBeVisible();
  await shot(page, "7-escolha-difere", project);
  await region(page, "Variação").getByRole("button", { name: "Voltar para a apuração" }).click();
  await expect(region(page, "Variação").getByRole("radio", { name: new RegExp(`${INIMIGO}.*4 votos`) })).toBeChecked();

  // Person overrides: one out, one in by name, and one in who needs a name first.
  const reviewRow = (name: string) => page.getByRole("region", { name: "Pessoas" }).getByRole("listitem").filter({ hasText: name });
  await reviewRow(joao.name).getByText("Excluir").click();
  await expect(reviewRow(joao.name).getByText("Exclusão manual")).toBeVisible();
  await reviewRow(bia.name).getByText("Incluir").click();
  await expect(reviewRow(bia.name).getByText("Inclusão manual")).toBeVisible();
  await reviewRow(noNameRow).getByText("Incluir").click();
  await expect(page.getByRole("dialog")).toContainText("ainda não tem nome aqui");
  await shot(page, "8-nome-para-incluir", project);
  await page.getByRole("dialog").getByLabel("Nome").fill(noName.name);
  await page.getByRole("dialog").getByRole("button", { name: "Incluir" }).click();
  await expect(reviewRow(noName.name).getByText("Inclusão manual")).toBeVisible();
  await expect(page.getByText("6 participam · 4 fora")).toBeVisible();
  await expect(region(page, "Faixa de preço").getByRole("radio", { name: new RegExp(`${DEAR.replaceAll("$", "\\$")}.*3 votos`) })).toBeChecked();
  await shot(page, "9-revisao", project);

  // Draw, with faults on the results.
  await fault("undeliverable_131026", caio);
  await fault("server_error_5xx", ana);
  await fault("duplicates", maria);
  await fault("silent", ze);
  await fault("never_read", bia);
  await page.getByRole("button", { name: "Sortear", exact: true }).click();
  const confirmDraw = page.getByRole("alertdialog");
  await expect(confirmDraw).toContainText(`${INIMIGO}, ${DEAR}.`);
  await expect(confirmDraw).toContainText("6 pessoas recebem o resultado e 1 pessoa recebe o aviso de fora");
  await shot(page, "10-confirmar-sorteio", project);
  await confirmDraw.getByRole("button", { name: "Sortear", exact: true }).click();

  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveAttribute("aria-selected", "true");
  await expect(listRow(page, ana.name)).toContainText("Lido", LIVE);
  await expect(listRow(page, maria.name)).toContainText("Lido", LIVE);
  await expect(listRow(page, caio.name)).toContainText("Falhou", LIVE);
  await expect(listRow(page, ze.name)).toContainText("Enviado", LIVE);
  await expect(listRow(page, bia.name)).toContainText("Entregue", LIVE);
  await expect(listRow(page, noName.name)).toContainText("Lido", LIVE);
  await expect(listRow(page, lucia.name)).toContainText("Aviso de fora");
  await expect(listRow(page, lucia.name)).toContainText("Lido", LIVE);
  await expect(tabPanel(page).getByRole("listitem")).toHaveCount(7);
  await shot(page, "11-resultados", project);

  // The failed Result goes out again from its own row.
  await page.waitForTimeout(6_500);
  await listRow(page, caio.name).getByRole("button", { name: "Reenviar" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Reenviar" }).click();
  await expect(listRow(page, caio.name)).toContainText("Lido", LIVE);

  // What each person read: their own target, and nothing for who shouldn't hear.
  const loop = [ana, maria, caio, ze, bia, noName];
  const ids = new Map(await Promise.all(loop.map(async (person) => [await idOf(person), person] as const)));
  const chain = await chainOf(eventId as string);
  expect(chain).toHaveLength(6);
  const targetOf = (person: Member, pairs: typeof chain) =>
    ids.get(pairs.find((pair) => ids.get(pair.giverId) === person)?.receiverId ?? "")?.name;
  for (const person of loop) {
    const results = (await inbox(person)).filter((message) => message.includes("Você tirou:"));
    expect(results.length, person.name).toBeGreaterThan(0);
    for (const message of results) {
      expect(message).toContain(`O sorteio do amigo secreto *${EVENT}* foi realizado.`);
      expect(message).toContain(`Você tirou: *${targetOf(person, chain)}*`);
      expect(message).toContain(`Modalidade: *${INIMIGO}*\n💵 Faixa de preço: *${DEAR}*`);
    }
  }
  expect((await inbox(lucia)).at(-1)).toContain("você não participa desta rodada");
  for (const person of [joao, tiago, rene]) {
    expect((await inbox(person)).filter((message) => message.includes("foi realizado")), person.name).toEqual([]);
  }

  // Repair: Maria leaves, and only whoever drew her hears, with a failure on the way.
  const giverOfMaria = loop.find((person) => targetOf(person, chain) === maria.name) as Member;
  const mariasTarget = targetOf(maria, chain);
  const sendsBefore = (await accepted()).length;
  await page.waitForTimeout(6_500);
  await fault("undeliverable_131026", giverOfMaria);
  await page.goto(`/eventos/${eventId}/pessoas/${await idOf(maria)}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("o painel não mostra quem é");
  await shot(page, "12-confirmar-reparo", project);
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));

  await expect(listRow(page, maria.name)).toContainText("Fora do sorteio");
  await expect(listRow(page, maria.name).getByRole("button", { name: "Reenviar" })).toHaveCount(0);
  await expect(page.getByText("1 mensagem depois de ajustar o sorteio")).toBeVisible();
  await expect(page.getByText("1 falhou")).toBeVisible(LIVE);
  await shot(page, "13-atualizacao-falhou", project);

  await page.waitForTimeout(6_500);
  await tapThroughDialog(page, "Reenviar falhas", "Reenviar");
  await expect(page.getByText("1 falhou")).toBeHidden(LIVE);
  await expect.poll(async () => (await updatesOf(eventId as string)).every((row) => row.state === "sent"), LIVE).toBe(true);
  await expect.poll(async () => (await accepted()).length, LIVE).toBe(sendsBefore + 2);

  const updates = (await accepted()).slice(sendsBefore);
  for (const update of updates) {
    expect(update.to).toBe(giverOfMaria.phone);
    expect(renderTemplate(update.template)).toContain(`amigo secreto *${EVENT} (atualizado)* foi realizado.`);
    expect(renderTemplate(update.template)).toContain(`Você tirou: *${mariasTarget}*`);
  }
  await shot(page, "14-reparado", project);

  // Every list now says she left, and none of them says anything about who drew her.
  await tab(page, "Pessoas");
  await expect(personRow(page, maria.name)).toContainText("Fora do sorteio");
  await expect(personRow(page, maria.name)).not.toContainText("Respondeu");
  await shot(page, "15-pessoas-depois", project);
  await tab(page, "Votos");
  await expect(reviewRow(maria.name).getByText("Saiu depois do sorteio")).toBeVisible();
  await expect(reviewRow(maria.name).getByText("Exclusão manual")).toHaveCount(0);
  await expect(reviewRow(joao.name).getByText("Exclusão manual")).toBeVisible();
  // The counts stay what the draw was decided on.
  await expect(region(page, "Variação").getByRole("radio", { name: new RegExp(`${INIMIGO}.*4 votos`) })).toBeChecked();
  await shot(page, "16-votos-depois", project);

  // Her answer is still on her own page, beside the fact that she left.
  await page.goto(`/eventos/${eventId}/pessoas/${await idOf(maria)}`);
  await expect(page.getByText("Fora do sorteio")).toBeVisible();
  await expect(page.getByText("Prefiro livros de poesia")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tirar do sorteio" })).toHaveCount(0);
  await shot(page, "17-pessoa-fora", project);

  // Still one closed loop, over everyone who's left.
  const repaired = await chainOf(eventId as string);
  expect(repaired).toHaveLength(5);
  const seen = new Set<string>();
  let at = repaired[0].giverId;
  while (!seen.has(at)) {
    seen.add(at);
    at = repaired.find((pair) => pair.giverId === at)?.receiverId as string;
  }
  expect(seen.size).toBe(5);
  expect(seen.has(await idOf(maria))).toBe(false);
});
