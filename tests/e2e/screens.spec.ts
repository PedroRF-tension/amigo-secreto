import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { deleteEvent, logIn, seedEvent, type CrewMember } from "./helpers/draw-event";

/**
 * The states a normal walk doesn't reach, at every stage: the longest names, nothing at all, a page on
 * its way and one that isn't there, and whether a thumb can hit everything. Against a production build
 * and the Graph simulator, because one Event here really draws: npm run rehearsal -- screens
 */
const SIM = process.env.SIM_CONTROL_URL ?? "";

test.skip(!SIM, "needs the Graph simulator: set SIM_CONTROL_URL");

/** An area only shows once it can hold something, so each stage has its own tabs. */
const TABS = {
  rascunho: ["Pessoas", "Ajustes"],
  aberto: ["Pessoas", "Votos", "Ajustes"],
  apuracao: ["Pessoas", "Votos", "Ajustes"],
  sorteado: ["Pessoas", "Votos", "Resultado", "Ajustes"],
} as const;

type StageSlug = keyof typeof TABS;

const LONG_EVENT = "Confraternização Extraordinária da Família Araújo e Agregados".slice(0, 60);
const LONG_PERSON = "Maria Antônia de Albuquerque Cavalcanti Bragança e Orléans de Sá Magalhães Côrtes".slice(0, 80);
/** Nothing to wrap on, the worst a name can do to a row. */
const UNBROKEN = "Wolfeschlegelsteinhausenbergerdorff".repeat(2).slice(0, 60);
const LONG_VARIATION = "Amigo da Onça com Chocolate Já";
const LONG_PRICE = "De R$ 1.000,00 até R$ 2.000,00";

const LONG_CREW: CrewMember[] = [
  {
    name: LONG_PERSON,
    ticks: [0],
    price: 0,
    observation: "Prefiro livros de poesia, chocolate amargo e nada de perfume, por causa da minha rinite. Calço 38.",
  },
  { name: UNBROKEN, ticks: [0], price: 0 },
  { name: "Ana Conceição", ticks: [0, 1], price: 1 },
  { name: "João Araújo", ticks: [1], price: 1 },
  { name: "Renê de Albuquerque Cavalcanti Bragança", answer: "none" },
];

let created: string[];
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
  expect(pageErrors).toEqual([]);
});

async function seeded(...args: Parameters<typeof seedEvent>) {
  const event = await seedEvent(...args);
  created.push(event.eventId);
  return event;
}

const OPEN = { stage: "collecting", closeReason: null, closedAt: null } as const;
const DRAFT = { ...OPEN, stage: "draft", invitesSentAt: null } as const;

async function withLongOptions(eventId: string) {
  const { priceRanges, variations } = schema;
  await db().update(variations).set({ label: LONG_VARIATION }).where(and(eq(variations.eventId, eventId), eq(variations.position, 0)));
  await db().update(priceRanges).set({ label: LONG_PRICE }).where(and(eq(priceRanges.eventId, eventId), eq(priceRanges.position, 0)));
}

async function shot(page: Page, name: string, project: string) {
  await page.waitForTimeout(600);
  await page.screenshot({ path: `screenshots/${project}/${name}.png`, fullPage: true });
}

async function expectNoSidewaysScroll(page: Page, where: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, where).toBeLessThanOrEqual(innerWidth);
}

/**
 * Anything too small to hit: under WCAG's 24 px wide, or shorter than HeroUI's default control. That's 40 px
 * under a thumb and 36 px under a mouse, where a compact control is still easy to reach.
 */
function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const minHeight = matchMedia("(pointer: coarse)").matches ? 40 : 36;
    const selector = 'button, a[href], [role="tab"], label:has(input[type="radio"]), label:has(input[type="checkbox"])';
    const small: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(selector)) {
      const { height, width } = element.getBoundingClientRect();
      // A dialog's "Descartar" is a 1 px button for screen readers, which no thumb can see.
      if (width >= 2 && height >= 2 && (height < minHeight || width < 24)) {
        const label = element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 30) || element.className;
        small.push(`${label}: ${Math.round(width)}x${Math.round(height)}`);
      }
    }
    return small;
  });
}

async function walkTabs(page: Page, stage: StageSlug, label: string, project: string, check?: () => Promise<void>) {
  await expect(page.getByRole("tab")).toHaveText([...TABS[stage]]);
  for (const tab of TABS[stage]) {
    await page.getByRole("tab", { name: tab }).click();
    await expectNoSidewaysScroll(page, `${label} ${tab}`);
    await check?.();
    await shot(page, `${label}-${tab.toLowerCase()}`, project);
  }
}

async function draw(page: Page, eventId: string) {
  await page.goto(`/eventos/${eventId}`);
  await page.getByRole("button", { name: "Sortear", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sortear", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveAttribute("aria-selected", "true");
}

test("the longest names fit every stage, without sideways scrolling", async ({ page }, info) => {
  test.setTimeout(120_000);
  const project = info.project.name;

  // A draft and an open form, with a name typed by the admin and answers still to come.
  const draftCrew = LONG_CREW.map((person) => ({ name: person.name, answer: "none" as const }));
  const draft = await seeded(LONG_EVENT, draftCrew, DRAFT);
  await withLongOptions(draft.eventId);
  await page.goto(`/eventos/${draft.eventId}`);
  await walkTabs(page, "rascunho", "longo-rascunho", project);

  const open = await seeded(LONG_EVENT, LONG_CREW, OPEN);
  await withLongOptions(open.eventId);
  await page.goto(`/eventos/${open.eventId}`);
  await walkTabs(page, "aberto", "longo-aberto", project);

  const closed = await seeded(LONG_EVENT, LONG_CREW);
  await withLongOptions(closed.eventId);
  await page.goto(`/eventos/${closed.eventId}`);
  await walkTabs(page, "apuracao", "longo-apuracao", project);

  await draw(page, closed.eventId);
  await expect(page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: "Ana Conceição" })).toContainText("Lido", {
    timeout: 30_000,
  });
  await walkTabs(page, "sorteado", "longo-sorteado", project);

  // The person's own page, with everything on it at its longest.
  await page.goto(`/eventos/${closed.eventId}/pessoas/${closed.people[0].id}`);
  await expect(page.getByRole("heading", { name: LONG_PERSON })).toBeVisible();
  await expectNoSidewaysScroll(page, "pessoa");
  await shot(page, "longo-pessoa", project);
  await page.goto(`/eventos/${closed.eventId}/pessoas/${closed.people[1].id}`);
  await expectNoSidewaysScroll(page, "pessoa sem espaços");
  await shot(page, "longo-pessoa-sem-espacos", project);

  // The list, with three of them in it.
  await page.goto("/");
  await expect(page.getByRole("link", { name: new RegExp(LONG_EVENT) }).first()).toBeVisible();
  await expectNoSidewaysScroll(page, "lista");
  await shot(page, "longo-lista", project);
});

test("the smallest phone still fits the longest names", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 320, height: 640 });
  const closed = await seeded(LONG_EVENT, LONG_CREW);
  await withLongOptions(closed.eventId);
  await page.goto(`/eventos/${closed.eventId}`);
  await walkTabs(page, "apuracao", "longo-320", info.project.name);
});

test("every area says so when it has nothing yet", async ({ page }, info) => {
  const project = info.project.name;
  const draft = await seeded("Festa sem ninguém", [], DRAFT);
  await page.goto(`/eventos/${draft.eventId}`);
  await expect(page.getByText("Ninguém por aqui ainda")).toBeVisible();
  await shot(page, "vazio-pessoas", project);
  // With no form sent and no draw yet, those areas don't exist rather than saying they're empty.
  await expect(page.getByRole("tab", { name: "Votos" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveCount(0);

  const open = await seeded("Formulário sem ninguém", [], OPEN);
  await page.goto(`/eventos/${open.eventId}`);
  await page.getByRole("tab", { name: "Votos" }).click();
  await expect(page.getByText("Ninguém para apurar")).toBeVisible();
  await shot(page, "vazio-votos", project);
});

/** Holds real navigations, and lets prefetches through: they're what makes the skeleton instant. */
async function holdNavigations(page: Page): Promise<() => void> {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/*", async (route) => {
    const headers = route.request().headers();
    if (headers.rsc && !headers["next-router-prefetch"]) await released;
    await route.continue().catch(() => {});
  });
  return release;
}

const skeleton = (page: Page) => page.getByRole("status", { name: "Carregando" });

test("a tap shows the page's shape until the server answers", async ({ page }, info) => {
  const project = info.project.name;
  await seeded("Festa demorada", LONG_CREW.slice(2));

  // Coming from the list, whose links prefetch what the skeleton needs.
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  let release = await holdNavigations(page);
  await page.getByRole("link", { name: /Festa demorada/ }).click();
  await expect(skeleton(page)).toBeVisible();
  await shot(page, "carregando-evento", project);
  release();
  await expect(page.getByRole("heading", { name: "Festa demorada" })).toBeVisible();
  await expect(skeleton(page)).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });

  // Back to the list.
  await page.waitForLoadState("networkidle");
  release = await holdNavigations(page);
  await page.getByRole("link", { name: "Eventos", exact: true }).click();
  await expect(skeleton(page)).toBeVisible();
  await shot(page, "carregando-lista", project);
  release();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("a missing page says so in Portuguese, with a way back", async ({ page }, info) => {
  const event = await seeded("Festa existente", []);
  for (const path of [`/eventos/${randomUUID()}`, "/nao-existe", `/eventos/${event.eventId}/pessoas/${randomUUID()}`]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByText("Página não encontrada")).toBeVisible();
  }
  await shot(page, "nao-encontrada", info.project.name);
  await page.getByRole("link", { name: "Voltar para os eventos" }).click();
  await expect(page.getByRole("heading", { name: "Eventos" })).toBeVisible();
});

test("a thumb can hit everything, at every stage", async ({ page }) => {
  test.setTimeout(120_000);
  const offenders = new Set<string>();
  const note = async (where: string) => {
    for (const target of await smallTargets(page)) offenders.add(`${where} > ${target}`);
  };
  const walk = async (where: string, stage: StageSlug) => {
    for (const tab of TABS[stage]) {
      await page.getByRole("tab", { name: tab }).click();
      await page.waitForTimeout(200);
      await note(`${where} ${tab}`);
    }
  };

  await page.goto("/");
  await note("lista");
  await page.goto("/eventos/novo");
  await note("novo evento");

  const draft = await seeded("Toque no rascunho", LONG_CREW.slice(2), DRAFT);
  await page.goto(`/eventos/${draft.eventId}`);
  await walk("rascunho", "rascunho");

  const open = await seeded("Toque no aberto", LONG_CREW, OPEN);
  await page.goto(`/eventos/${open.eventId}`);
  await page.getByRole("button", { name: "Adicionar pessoas" }).click();
  await note("aberto, adicionando");
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Selecionar" }).click();
  await note("aberto, selecionando");
  await page.getByRole("button", { name: "Cancelar" }).click();
  await walk("aberto", "aberto");

  const closed = await seeded("Toque na apuração", LONG_CREW);
  await page.goto(`/eventos/${closed.eventId}`);
  await walk("apuração", "apuracao");

  await draw(page, closed.eventId);
  await expect(page.getByRole("tabpanel").getByRole("button", { name: "Reenviar" }).first()).toBeVisible({ timeout: 30_000 });
  await walk("sorteado", "sorteado");

  await page.goto(`/eventos/${closed.eventId}/pessoas/${closed.people[0].id}`);
  await note("pessoa");

  expect([...offenders]).toEqual([]);
});
