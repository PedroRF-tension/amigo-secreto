/**
 * Walks the Flow through the simulator at phone width, in both themes, and saves each screen to screenshots/flow.
 * Includes an Event whose admin-typed names are full of markdown, to show they stay literal.
 *
 *   SIM_URL=http://localhost:3141 npx tsx --env-file=.env.local dev/simulator/flow/screenshots.mts
 *
 * Needs the app and `npm run sim:flow` running against the same database. Its Events are deleted at the end.
 */
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "@playwright/test";
import postgres from "postgres";

const SIM_URL = process.env.SIM_URL ?? "http://localhost:3141";
const OUT = "screenshots/flow";
const sql = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });

interface Fixture {
  name: string;
  organizer: string;
  stage?: string;
  variations: string[];
  priceRanges: string[];
}

const created: string[] = [];

async function personIn({ name, organizer, stage = "collecting", variations, priceRanges }: Fixture): Promise<string> {
  const [event] = await sql`
    insert into events (name, organizer_name, stage) values (${name}, ${organizer}, ${stage}) returning id`;
  created.push(event.id);
  for (const [position, label] of variations.entries()) {
    await sql`insert into variations (event_id, label, position) values (${event.id}, ${label}, ${position})`;
  }
  for (const [position, label] of priceRanges.entries()) {
    await sql`insert into price_ranges (event_id, label, position) values (${event.id}, ${label}, ${position})`;
  }
  const token = randomBytes(16).toString("base64url");
  const digits = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  await sql`
    insert into people (event_id, phone, phone_key, flow_token, consent_at)
    values (${event.id}, ${`55489${digits}`}, ${`5548${digits}`}, ${token}, now())`;
  return token;
}

const FIRMA: Fixture = {
  name: "Firma 2026",
  organizer: "Pedro",
  variations: ["Inimigo Secreto", "Amigolate", "Livro surpresa"],
  priceRanges: ["Até R$ 50", "R$ 50 a R$ 100", "R$ 100 a R$ 200"],
};

async function walk(page: Page, theme: string) {
  const phone = page.getByRole("region", { name: "Telefone" });
  const shot = (name: string) => phone.screenshot({ path: `${OUT}/${theme}-${name}.png` });
  const next = (label = "Continuar") => phone.getByRole("button", { name: label }).click();
  const open = async (token: string) => {
    await page.goto(SIM_URL);
    await page.locator("#lint").getByText("Passa no lint").waitFor();
    await page.locator("#pessoa").selectOption(token);
    await page.getByRole("button", { name: "Abrir formulário" }).click();
    await phone.getByRole("button").first().waitFor();
  };
  const noProblems = async () => {
    const problems = await page.locator("#problemas").innerText();
    if (problems !== "Nenhum.") throw new Error(`The simulator flagged: ${problems}`);
  };

  // The usual walk: four steps, then someone reopening the form.
  const token = await personIn(FIRMA);
  await open(token);
  await phone.getByText("Pedro convidou você").waitFor();
  await shot("1-name");
  await phone.getByLabel("Nome completo").fill("Ana Souza");
  await next();
  await phone.getByLabel("Inimigo Secreto").check();
  await phone.getByLabel("Amigolate").check();
  await shot("2-variations");
  await next();
  await phone.getByLabel("R$ 50 a R$ 100").check();
  await shot("3-price-range");
  await next();
  await phone.getByLabel("Observação").fill("Alergia a amendoim. Calço 38.");
  await shot("4-observation");
  await noProblems();
  await next("Enviar resposta");
  await phone.getByText("Formulário encerrado.").waitFor();
  await open(token);
  await phone.getByText("Resposta já enviada").waitFor();
  await shot("5-already-answered");

  // A closed form.
  await open(await personIn({ ...FIRMA, stage: "closed" }));
  await phone.getByText("Respostas encerradas").waitFor();
  await shot("6-closed");

  // One Variation and one Price Range: the price step goes away and the count changes.
  await open(await personIn({ ...FIRMA, variations: ["Inimigo Secreto"], priceRanges: ["Até R$ 50"] }));
  await phone.getByLabel("Nome completo").fill("Ana Souza");
  await next();
  await phone.getByLabel("Inimigo Secreto").check();
  await shot("7-single-variation");
  await next();
  await phone.getByLabel("Observação").waitFor();
  await shot("8-single-review");
  await noProblems();

  // Markdown in everything an admin or a person can type, which must show up literally.
  await open(
    await personIn({
      name: "**Festa** _da_ ~~firma~~",
      organizer: "[Pedro](http://x.co)",
      variations: ["**Grátis** para todos", "*Amigo* _oculto_", "[clique](http://x.co)"],
      priceRanges: ["**R$ 1**", "~~R$ 2~~"],
    }),
  );
  await shot("9-markdown-name");
  await phone.getByLabel("Nome completo").fill("Ana **Negrito** _Souza_");
  await next();
  await phone.getByLabel("**Grátis** para todos").check();
  await phone.getByLabel("*Amigo* _oculto_").check();
  await next();
  await phone.getByLabel("**R$ 1**").check();
  await next();
  await phone.getByLabel("Observação").waitFor();
  await shot("10-markdown-review");
  await noProblems();
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  for (const colorScheme of ["light", "dark"] as const) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme });
    await walk(await context.newPage(), colorScheme);
    await context.close();
  }
  console.log(`Saved to ${OUT}`);
} finally {
  await browser.close();
  if (created.length > 0) await sql`delete from events where id in ${sql(created)}`;
  await sql.end();
}
