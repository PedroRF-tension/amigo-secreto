import { expect, test, type Locator, type Page } from "@playwright/test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { seedEvents } from "../../scripts/lib/seed";
import { db, schema } from "../../src/db";
import { deleteEvent, seedEvent } from "./helpers/draw-event";

const KEY = process.env.ADMIN_KEY ?? "";

type Seeded = Awaited<ReturnType<typeof seedEvents>>;

let seeded: Seeded;
let pageErrors: string[];

/** Its own fresh Events for each project, gone afterwards, so this doesn't disturb the other specs. */
test.beforeEach(async ({ page }) => {
  await db().execute(sql`truncate rate_limits`);
  seeded = await seedEvents(db());
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("/entrar");
  await page.getByLabel("Chave de acesso").fill(KEY);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
});

test.afterEach(async () => {
  const ids = Object.values(seeded).map((event) => event.id);
  await db().delete(schema.events).where(inArray(schema.events.id, ids));
  // Hydration mismatches and crashes only show up here in a production build.
  expect(pageErrors).toEqual([]);
});

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

function personRow(page: Page, name: string | RegExp): Locator {
  return page.getByRole("region", { name: "Pessoas" }).getByRole("listitem").filter({ hasText: name });
}

function section(page: Page, title: "Variação" | "Faixa de preço"): Locator {
  return page.getByRole("region", { name: title });
}

type Group = "Participam" | "A definir" | "Sem resposta" | "Fora";

/** The row, only if it's in that group: the group is what says whether someone's in or out. */
function rowIn(page: Page, group: Group, name: string | RegExp): Locator {
  return page
    .getByRole("region", { name: "Pessoas" })
    .getByRole("region", { name: group, exact: true })
    .getByRole("listitem")
    .filter({ hasText: name });
}

/** Each row's decision sits behind its quiet menu. */
async function decide(page: Page, row: Locator, choice: "Incluir" | "Excluir" | "Seguir a apuração") {
  await row.getByRole("button", { name: /^Decisão sobre/ }).click();
  await page.getByRole("menuitem", { name: choice }).click();
}

test("a tied Variation is exposed and the admin settles it", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.closed.id}`);

  // A closed Event opens on the review.
  const variation = section(page, "Variação");
  await expect(variation.getByText("Escolha uma das opções empatadas")).toBeVisible();
  await expect(personRow(page, "Ana Souza").getByText("Falta definir a variação")).toBeVisible();
  await expect(page.getByText("0 participam · 4 a definir · 2 fora")).toBeVisible();
  await shot(page, "votos-empate", info.project.name);

  await variation.getByText("Amigolate").click();

  await expect(variation.getByText("Sua escolha")).toBeVisible();
  await expect(variation.getByText("Escolha uma das opções empatadas")).toBeHidden();
  await expect(rowIn(page, "Participam", "Carla Dias")).toBeVisible();
  await expect(personRow(page, "Bruno Lima").getByText("Não marcou Amigolate")).toBeVisible();
  await shot(page, "votos-empate-escolhido", info.project.name);

  // It's stored, not just shown.
  await page.reload();
  await expect(section(page, "Variação").getByText("Sua escolha")).toBeVisible();

  await section(page, "Variação").getByRole("button", { name: "Voltar para a apuração" }).click();
  await expect(section(page, "Variação").getByText("Escolha uma das opções empatadas")).toBeVisible();
});

test("an open form's tie is provisional and asks nothing, until the form closes", async ({ page }, info) => {
  const { eventId } = await seedEvent(
    "Empate em aberto",
    [
      { name: "Ana Souza", ticks: [0, 1], price: 0 },
      { name: "Bruno Lima", answer: "none" },
    ],
    { stage: "collecting", closeReason: null, closedAt: null },
  );
  try {
    await page.goto(`/eventos/${eventId}`);
    await page.getByRole("tab", { name: "Votos" }).click();

    // Calm: it says where things stand, and nobody has to decide anything yet.
    const variation = section(page, "Variação");
    await expect(variation.getByText("Empate por enquanto.")).toBeVisible();
    await expect(variation.getByRole("alert")).toHaveCount(0);
    await expect(variation.getByText("Escolha uma das opções empatadas")).toHaveCount(0);

    // The vote that exists shows, marked as provisional, and it doesn't pick anything.
    const price = section(page, "Faixa de preço");
    await expect(price.getByText("Provisório")).toBeVisible();
    await expect(price.getByRole("radio", { name: /Até R\$ 50.*1 voto/ })).not.toBeChecked();
    await expect(price.getByRole("radio", { name: /R\$ 50 a R\$ 100.*0 votos/ })).not.toBeChecked();

    // Who hasn't answered can still answer.
    await expect(rowIn(page, "Sem resposta", "Bruno Lima").getByText("Ainda pode responder")).toBeVisible();
    await expect(rowIn(page, "Fora", "Bruno Lima")).toHaveCount(0);
    await expect(page.getByText("0 participam · 1 a definir · 1 sem resposta")).toBeVisible();
    await shot(page, "votos-aberto-empate", info.project.name);

    // Closed, the same tie is the admin's to settle, and Bruno is out.
    await page.getByRole("button", { name: "Fechar formulário" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Fechar", exact: true }).click();
    await expect(section(page, "Variação").getByText("Escolha uma das opções empatadas")).toBeVisible();
    await expect(section(page, "Faixa de preço").getByText("Provisório")).toBeVisible();
    await expect(rowIn(page, "Fora", "Bruno Lima")).toBeVisible();
    await expect(page.getByText("0 participam · 1 a definir · 1 fora")).toBeVisible();
    await shot(page, "votos-fechado-empate", info.project.name);

    // With a winner the count is final: only votes from people in it.
    await section(page, "Variação").getByText("Amigolate").click();
    await expect(section(page, "Faixa de preço").getByText("Provisório")).toBeHidden();
    await expect(section(page, "Faixa de preço").getByRole("radio", { name: /Até R\$ 50.*1 voto/ })).toBeChecked();
  } finally {
    await deleteEvent(eventId);
  }
});

test("a tied Price Range counts only votes from the winning Variation", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);

  const price = section(page, "Faixa de preço");
  await expect(price.getByText("Escolha uma das opções empatadas")).toBeVisible();
  // João ticked only the loser, so his vote for the top range doesn't count.
  await expect(price.getByRole("radio", { name: /R\$ 100 a R\$ 200.*0 votos/ })).toBeAttached();
  await expect(personRow(page, "João Pires").getByText("Não marcou Inimigo Secreto")).toBeVisible();
  await shot(page, "votos-empate-faixa", info.project.name);
});

test("picks that disagree with the Tally are flagged, and the price follows the Variation", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.overridden.id}`);

  const variation = section(page, "Variação");
  await expect(variation.getByText("Sua escolha difere da apuração")).toBeVisible();
  await expect(variation.getByText("Pelos votos, ganharia Inimigo Secreto.")).toBeVisible();
  // Only Nina and Otávio ticked Amigolate and aren't excluded: one vote each.
  await expect(section(page, "Faixa de preço").getByRole("radio", { name: /Até R\$ 50.*1 voto/ })).toBeAttached();
  await expect(section(page, "Faixa de preço").getByRole("radio", { name: /R\$ 100 a R\$ 200.*1 voto/ })).toBeAttached();
  await expect(personRow(page, "Paula Reis").getByText("Exclusão manual")).toBeVisible();
  await expect(personRow(page, "Quim Barros").getByText("Inclusão manual")).toBeVisible();
  await expect(rowIn(page, "Participam", "Tia Rosa")).toBeVisible();
  await shot(page, "votos-divergente", info.project.name);
});

test("excluding recalculates at once and undoing restores the votes", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);
  const variation = section(page, "Variação");
  await expect(variation.getByRole("radio", { name: /Inimigo Secreto.*4 votos/ })).toBeAttached();
  await expect(page.getByText("4 participam · 3 fora")).toBeVisible();

  // Nothing to go back to yet, so the menu doesn't offer it.
  const gabi = personRow(page, "Gabi Prado");
  await gabi.getByRole("button", { name: "Decisão sobre Gabi Prado" }).click();
  await expect(page.getByRole("menuitem", { name: "Seguir a apuração" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Excluir" }).click();

  await expect(variation.getByRole("radio", { name: /Inimigo Secreto.*3 votos/ })).toBeAttached();
  await expect(gabi.getByText("Exclusão manual")).toBeVisible();
  await expect(page.getByText("3 participam · 4 fora")).toBeVisible();
  // Her price vote went too, which breaks the tie.
  await expect(section(page, "Faixa de preço").getByText("Escolha uma das opções empatadas")).toBeHidden();
  await shot(page, "votos-excluida", info.project.name);

  await page.reload();
  const gabiAgain = personRow(page, "Gabi Prado");
  await expect(gabiAgain.getByText("Exclusão manual")).toBeVisible();
  await decide(page, gabiAgain, "Seguir a apuração");

  await expect(section(page, "Variação").getByRole("radio", { name: /Inimigo Secreto.*4 votos/ })).toBeAttached();
  await expect(page.getByText("4 participam · 3 fora")).toBeVisible();
});

test("including someone with no name asks for one, and adds no vote", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);
  const nameless = personRow(page, /\+55 48/);
  await expect(nameless.getByText("Sem resposta")).toBeVisible();

  await decide(page, nameless, "Incluir");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Qual é o nome?" })).toBeVisible();
  await shot(page, "votos-digitar-nome", info.project.name);

  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(dialog).toBeHidden();
  await expect(nameless.getByText("Sem resposta")).toBeVisible();

  await decide(page, nameless, "Incluir");
  await dialog.getByLabel("Nome").fill("Tio Beto");
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await expect(dialog).toBeHidden();

  const included = personRow(page, "Tio Beto");
  await expect(included.getByText("Inclusão manual")).toBeVisible();
  await expect(rowIn(page, "Participam", "Tio Beto")).toBeVisible();
  await expect(section(page, "Variação").getByRole("radio", { name: /Inimigo Secreto.*4 votos/ })).toBeAttached();
});

test("including someone with only a panel name confirms it, pre-filled, and undoing asks nothing", async ({ page }, info) => {
  const { eventId, people } = await seedEvent("Só o apelido", [
    { name: "Ana Souza", ticks: [0], price: 0 },
    { name: "Beto do RH", answer: "none" },
  ]);
  const stored = async () => (await db().select().from(schema.people).where(eq(schema.people.id, people[1].id)))[0];
  try {
    await page.goto(`/eventos/${eventId}`);
    const row = personRow(page, "Beto do RH");

    await decide(page, row, "Incluir");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Confirme o nome" })).toBeVisible();
    await expect(dialog.getByText("Quem tirar Beto do RH recebe o nome abaixo no WhatsApp.")).toBeVisible();
    await expect(dialog.getByLabel("Nome")).toHaveValue("Beto do RH");
    await shot(page, "votos-confirmar-nome", info.project.name);

    // Leaving changes nothing.
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(dialog).toBeHidden();
    await expect(rowIn(page, "Fora", "Beto do RH")).toBeVisible();
    expect((await stored()).override).toBeNull();

    // Today the domain only stores a typed name for someone with no name at all, so this stops at the include.
    await decide(page, row, "Incluir");
    await dialog.getByRole("button", { name: "Incluir" }).click();
    await expect(dialog).toBeHidden();
    await expect(rowIn(page, "Participam", "Beto do RH").getByText("Inclusão manual")).toBeVisible();
    await expect.poll(async () => (await stored()).override).toBe("include");

    await decide(page, row, "Seguir a apuração");
    await expect(rowIn(page, "Fora", "Beto do RH").getByText("Sem resposta")).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await stored()).override).toBeNull();
  } finally {
    await deleteEvent(eventId);
  }
});

test("a stale page that thought someone had a name opens the dialog, with no loose error", async ({ page }) => {
  const { eventId, people } = await seedEvent("Nome que sumiu", [
    { name: "Ana Souza", ticks: [0], price: 0 },
    { name: "Beto do RH", answer: "none" },
  ]);
  const setNames = (values: { panelName?: null; nameOverride: string | null }) =>
    db().update(schema.people).set(values).where(eq(schema.people.id, people[1].id));
  try {
    await setNames({ panelName: null, nameOverride: "Tia Rosa" });
    await page.goto(`/eventos/${eventId}`);
    const row = personRow(page, "Tia Rosa");
    await expect(row).toBeVisible();

    // The name goes after the page has loaded, so only the server knows.
    await setNames({ nameOverride: null });
    await decide(page, row, "Incluir");

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Qual é o nome?" })).toBeVisible();
    await expect(dialog.getByLabel("Nome")).toHaveValue("");
    await expect(page.getByText("Digite o nome da pessoa.")).toHaveCount(0);

    await dialog.getByLabel("Nome").fill("Tio Beto");
    await dialog.getByRole("button", { name: "Incluir" }).click();
    await expect(dialog).toBeHidden();
    await expect(rowIn(page, "Participam", "Tio Beto").getByText("Inclusão manual")).toBeVisible();
  } finally {
    await deleteEvent(eventId);
  }
});

test("a failed save keeps the name dialog open, with the reason on the field", async ({ page, context }) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);
  await decide(page, personRow(page, /\+55 48/), "Incluir");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill("Tio Beto");

  await context.setOffline(true);
  await dialog.getByRole("button", { name: "Incluir" }).click();
  await expect(dialog.getByText("Não deu para salvar")).toBeVisible();
  await expect(dialog.getByLabel("Nome")).toHaveValue("Tio Beto");
  await context.setOffline(false);

  await dialog.getByRole("button", { name: "Incluir" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowIn(page, "Participam", "Tio Beto")).toBeVisible();
});

test("someone who declined back when that existed is simply out, and can still be included", async ({ page }) => {
  await page.goto(`/eventos/${seeded.closed.id}`);

  const elisa = rowIn(page, "Fora", "Elisa Rocha");
  await expect(elisa.getByText("Não participa")).toBeVisible();
  await expect(page.getByText(/Não quis/)).toHaveCount(0);

  await decide(page, elisa, "Incluir");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(rowIn(page, "Participam", "Elisa Rocha").getByText("Inclusão manual")).toBeVisible();
});

test("closing goes to review, and reopening needs a future or empty deadline", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.collecting.id}`);
  await page.getByRole("tab", { name: "Votos" }).click();
  await expect(page.getByText("O formulário segue aberto")).toBeVisible();
  await shot(page, "votos-aberto", info.project.name);

  await page.getByRole("button", { name: "Fechar formulário" }).click();
  await shot(page, "fechar-dialogo", info.project.name);
  await page.getByRole("alertdialog").getByRole("button", { name: "Fechar", exact: true }).click();

  await expect(page.getByRole("button", { name: "Reabrir formulário" })).toBeVisible();
  // Lands on the review, whatever tab it was on.
  await expect(page.getByRole("tab", { name: "Votos" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("O formulário segue aberto")).toBeHidden();
  const [closed] = await db().select().from(schema.events).where(eq(schema.events.id, seeded.collecting.id));
  expect(closed.closeReason).toBe("manual");

  await page.getByRole("button", { name: "Reabrir formulário" }).click();
  const dialog = page.getByRole("dialog");
  const deadline = dialog.getByLabel("Novo prazo");
  await deadline.fill("2020-01-01T10:00");
  await dialog.getByRole("button", { name: "Reabrir", exact: true }).click();
  await expect(dialog.getByText("Escolha um prazo no futuro ou deixe em branco.")).toBeVisible();
  await shot(page, "reabrir-prazo-passado", info.project.name);

  await deadline.fill("");
  await dialog.getByRole("button", { name: "Reabrir", exact: true }).click();
  await expect(page.getByRole("button", { name: "Fechar formulário" })).toBeVisible();
  const [reopened] = await db().select().from(schema.events).where(eq(schema.events.id, seeded.collecting.id));
  expect(reopened.stage).toBe("collecting");
  expect(reopened.deadlineAt).toBeNull();
  expect(reopened.autoDraw).toBe(false);
});

test("a drawn Event shows the frozen result, with nothing to change", async ({ page }, info) => {
  await page.goto(`/eventos/${seeded.drawn.id}`);
  await page.getByRole("tab", { name: "Votos" }).click();

  await expect(section(page, "Variação").getByRole("radio", { name: /Inimigo Secreto/ })).toBeChecked();
  await expect(rowIn(page, "Participam", "Ana Souza")).toBeVisible();
  await expect(page.getByText(/^(Incluir|Excluir)$/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Decisão sobre/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Reabrir|Fechar/ })).toHaveCount(0);
  await expect(page.getByText("Sua escolha")).toHaveCount(0);
  await shot(page, "votos-sorteado", info.project.name);
});

test("the page keeps secrets out of what it sends the browser", async ({ page }) => {
  const response = await page.goto(`/eventos/${seeded.closed.id}`);
  const html = (await response?.text()) ?? "";

  const people = await db().select().from(schema.people).where(eq(schema.people.eventId, seeded.closed.id));
  expect(people.length).toBeGreaterThan(0);
  for (const person of people) expect(html).not.toContain(person.flowToken);
});

test("a dropped connection undoes the tap and says so, instead of crashing", async ({ page, context }, info) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);
  const gabi = personRow(page, "Gabi Prado");
  await expect(rowIn(page, "Participam", "Gabi Prado")).toBeVisible();

  await context.setOffline(true);
  await decide(page, gabi, "Excluir");
  await expect(page.getByText("Não deu para salvar")).toBeVisible();
  await expect(rowIn(page, "Participam", "Gabi Prado")).toBeVisible();
  await shot(page, "votos-sem-conexao", info.project.name);

  await context.setOffline(false);
  await decide(page, gabi, "Excluir");
  await expect(gabi.getByText("Exclusão manual")).toBeVisible();
  await expect(page.getByText("Não deu para salvar")).toBeHidden();
});

test("a dropped connection keeps the close dialog open with the reason", async ({ page, context }) => {
  await page.goto(`/eventos/${seeded.collecting.id}`);
  await page.getByRole("button", { name: "Fechar formulário" }).click();

  await context.setOffline(true);
  await page.getByRole("alertdialog").getByRole("button", { name: "Fechar", exact: true }).click();

  await expect(page.getByRole("alertdialog").getByText("Não deu para salvar")).toBeVisible();
  await context.setOffline(false);
});

test("an expired session goes back to the key form instead of failing quietly", async ({ page }) => {
  await page.goto(`/eventos/${seeded.priceTie.id}`);
  const gabi = personRow(page, "Gabi Prado");
  await expect(rowIn(page, "Participam", "Gabi Prado")).toBeVisible();

  await db().delete(schema.adminSessions);
  await decide(page, gabi, "Excluir");

  await expect(page.getByLabel("Chave de acesso")).toBeVisible();
  const [person] = await db()
    .select()
    .from(schema.people)
    .where(and(eq(schema.people.eventId, seeded.priceTie.id), eq(schema.people.fullName, "Gabi Prado")));
  expect(person.override).toBeNull();
});

test("the sweep closes a passed deadline and the open page follows on its own", async ({ page }) => {
  test.setTimeout(180_000);

  await page.goto(`/eventos/${seeded.collecting.id}`);
  await page.getByRole("tab", { name: "Votos" }).click();
  await expect(page.getByRole("button", { name: "Fechar formulário" })).toBeVisible();

  await db()
    .update(schema.events)
    .set({ deadlineAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.events.id, seeded.collecting.id));

  await expect(page.getByRole("button", { name: "Reabrir formulário" })).toBeVisible({ timeout: 150_000 });
  const [closed] = await db().select().from(schema.events).where(eq(schema.events.id, seeded.collecting.id));
  expect(closed.closeReason).toBe("deadline");
});
