import { expect, test, type Page } from "@playwright/test";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../src/db";
import { chainOf, deleteEvent, FULL_CREW, logIn, seedEvent, type SeededPerson } from "./helpers/draw-event";

/**
 * Who drew whom never reaches the browser (docs/adr/0004). Looking for field names would only catch the
 * leaks someone thought of, so this compares worlds: the same Event with a different secret chain has to
 * send the browser exactly the same bytes, whatever form a leak would take. It covers documents, the
 * Flight data behind navigation and refreshes, and server action responses, on a drawn Event and after a
 * repair. Against a production build: BASE_URL=... npx playwright test no-leak
 *
 * Sends stay paused throughout, so the only thing that differs between two worlds is the secret.
 */
const { drawAssignments, events, messageStatuses, outboxMessages, people, systemFlags } = schema;

type Chain = Awaited<ReturnType<typeof chainOf>>;

const FLIGHT_CHUNK = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
/** A reference to another Flight row. Dates ($D) and symbols ($S) aren't references, and stay as they are. */
const FLIGHT_REFERENCE = /\$[@LFQWKTBAIRnh]?[0-9a-f]+(?::[^"\\,\]}]*)?(?=["\\])/g;
/** Next keys a page's viewport and metadata by a random ID per request: 21 characters and a v or an m. */
const REQUEST_KEY = /(?<=["'])[\w-]{21}[vm](?=["'\\])/g;

/**
 * Async components finish in whatever order they like, and Flight numbers its rows as they do. So rows are
 * compared sorted, with their numbers gone. What's inside a row keeps its order, because a leak can live
 * in the order: a list of pairs and its reverse hold the same IDs the same number of times.
 */
function canonicalFlight(flight: string): string[] {
  return flight
    .split("\n")
    .filter(Boolean)
    .map((row) => row.replace(/^[0-9a-f]+:/, "").replace(FLIGHT_REFERENCE, "$ref").replace(REQUEST_KEY, "request"))
    .sort();
}

/**
 * A page streams past its loading.tsx, and how it's cut up depends on timing: what's ready sits in place, and
 * the rest follows in numbered pieces, with scripts saying where each one goes. This does what those scripts
 * do and drops the markers, which leaves every byte of the page itself, in its real order.
 */
function settleStream(body: string): string {
  const moves = [...body.matchAll(/\$R[CS]\("([^"]+)","([^"]+)"\)/g)].map(([, from, to]) => [from, to]);
  const pieces = new Map<string, string>();
  let page = body
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
    .replace(/<div hidden id="(S:\d+)">([\s\S]*?)<\/div>(?=<div hidden id="S:|<\/body>)/g, (_, id: string, piece: string) => {
      pieces.set(id, piece);
      return "";
    });
  // Once per move, because a piece can hold the placeholder for another.
  for (let pass = 0; pass < moves.length; pass += 1) {
    for (const [from, to] of moves) {
      page = from.startsWith("B:")
        ? page.replace(new RegExp(`<!--\\$\\?--><template id="${from}"></template>[\\s\\S]*?<!--/\\$-->`), () => pieces.get(to) ?? "")
        : page.replace(`<template id="${to}"></template>`, () => pieces.get(from) ?? "");
    }
  }
  return page.replace(/<!--\/?\$[?!]?-->/g, "");
}

function canonicalBody(body: string): { markup: string; flight: string[] } {
  if (!body.includes("<html")) return { markup: "", flight: canonicalFlight(body) };
  const chunks = [...body.matchAll(FLIGHT_CHUNK)].map((chunk) => JSON.parse(chunk[1]) as string);
  return { markup: settleStream(body), flight: canonicalFlight(chunks.join("")) };
}

/** Fails at the first byte that gives the secret away, with what's around it. */
function expectSameInBothWorlds(what: string, other: unknown, first: unknown) {
  const [a, b] = [JSON.stringify(first), JSON.stringify(other)];
  if (a === b) return;
  let at = 0;
  while (a[at] === b[at]) at += 1;
  const around = (text: string) => text.slice(Math.max(0, at - 200), at + 200);
  throw new Error(`${what} changes with who drew whom:\n  ${around(a)}\n  ${around(b)}`);
}

interface Seen {
  url: string;
  isAction: boolean;
  body: string;
}

let traffic: Seen[];

/**
 * Everything the browser receives, whoever asked for it, taken on its way in: a response's body is gone
 * once the page navigates away, which is what a redirecting action does. Static files hold no data.
 */
async function recordTraffic(page: Page) {
  traffic = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/_next/static")) return route.continue();
    const response = await route.fetch();
    const body = await response.text();
    traffic.push({ url: pathname, isAction: Boolean(request.headers()["next-action"]), body });
    await route.fulfill({ response, body });
  });
}

const actions = () => traffic.filter((entry) => entry.isAction);

/** Runs a tap and returns what its server action answered, which includes the page it re-rendered. */
async function actionResponse(tap: () => Promise<void>): Promise<ReturnType<typeof canonicalBody>> {
  const before = actions().length;
  await tap();
  await expect.poll(() => actions().length).toBeGreaterThan(before);
  return canonicalBody((actions().at(-1) as Seen).body);
}

/** Every page of the Event, as a document and as the Flight data a navigation or a refresh gets. */
async function pagesOf(page: Page, eventId: string, crew: SeededPerson[]) {
  const urls = [
    `/eventos/${eventId}`,
    `/eventos/${eventId}/ajustar`,
    ...crew.map((person) => `/eventos/${eventId}/pessoas/${person.id}`),
  ];
  const seen: Record<string, unknown> = {};
  for (const url of urls) {
    const document = await (await page.request.get(url)).text();
    const flight = await (await page.request.get(url, { headers: { RSC: "1" } })).text();
    traffic.push({ url, isAction: false, body: document }, { url, isAction: false, body: flight });
    seen[url] = { document: canonicalBody(document), flight: canonicalBody(flight) };
  }
  return seen;
}

const reversed = (chain: Chain): Chain =>
  chain.map(({ giverId, receiverId }) => ({ giverId: receiverId, receiverId: giverId }));

async function writeChain(eventId: string, chain: Chain) {
  await db().delete(drawAssignments).where(eq(drawAssignments.eventId, eventId));
  await db()
    .insert(drawAssignments)
    .values(chain.map((pair) => ({ eventId, ...pair })));
}

/** Back to just after the draw, under this chain, with no repair or resend having happened. */
async function restoreDrawn(eventId: string, chain: Chain) {
  await writeChain(eventId, chain);
  await db().update(people).set({ removedFromDrawAt: null }).where(eq(people.eventId, eventId));
  await db()
    .delete(outboxMessages)
    .where(
      and(
        eq(outboxMessages.eventId, eventId),
        // Keeps the Results and notices marked delivered, and drops whatever came after them.
        sql`(${outboxMessages.kind} = 'update' or ${outboxMessages.state} = 'queued')`,
      ),
    );
}

/** The panel's real states: everyone's message went out and got read. */
async function markDelivered(eventId: string) {
  const rows = await db()
    .update(outboxMessages)
    .set({ state: "sent", sentAt: new Date(Date.now() - 60 * 60_000) })
    .where(and(eq(outboxMessages.eventId, eventId), inArray(outboxMessages.kind, ["result", "left_out"])))
    .returning({ id: outboxMessages.id });
  for (const { id } of rows) {
    const wamid = `wamid.no-leak.${id}`;
    await db().update(outboxMessages).set({ wamid }).where(eq(outboxMessages.id, id));
    await db().insert(messageStatuses).values({ wamid, outboxId: id, status: "read", occurredAt: new Date() });
  }
}

async function undoDraw(eventId: string) {
  await db().delete(drawAssignments).where(eq(drawAssignments.eventId, eventId));
  await db().delete(outboxMessages).where(eq(outboxMessages.eventId, eventId));
  await db()
    .update(events)
    .set({ stage: "closed", drawnAt: null, chosenVariationId: null, chosenPriceRangeId: null })
    .where(eq(events.id, eventId));
}

async function pressDraw(page: Page, eventId: string) {
  await page.goto(`/eventos/${eventId}`);
  await page.getByRole("button", { name: "Sortear", exact: true }).click();
  const answer = await actionResponse(() =>
    page.getByRole("alertdialog").getByRole("button", { name: "Sortear", exact: true }).click(),
  );
  await expect(page.getByRole("tab", { name: "Resultado" })).toHaveAttribute("aria-selected", "true");
  return answer;
}

/** Sorts pairs by giver, so two chains compare as chains and not as insertion orders. */
const sameChain = (a: Chain, b: Chain) => {
  const key = (chain: Chain) =>
    chain
      .map((pair) => `${pair.giverId}>${pair.receiverId}`)
      .sort()
      .join();
  return key(a) === key(b);
};

let eventId: string;
/** In FULL_CREW's order: the first six are in the loop. */
let crew: SeededPerson[];

test.beforeEach(async ({ page }) => {
  await db()
    .insert(systemFlags)
    .values({ key: "messaging_paused", value: { code: 132069, category: "flow", since: new Date().toISOString() } })
    .onConflictDoNothing();
  await logIn(page);
  await recordTraffic(page);
  ({ eventId, people: crew } = await seedEvent("Segredo guardado", FULL_CREW));
});

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await deleteEvent(eventId);
  await db().delete(systemFlags).where(eq(systemFlags.key, "messaging_paused"));
});

test("the draw's own response and everything after it say the same, whoever drew whom", async ({ page }) => {
  test.setTimeout(180_000);

  // The draw's response, for two real draws that came out differently.
  const firstAnswer = await pressDraw(page, eventId);
  const firstChain = await chainOf(eventId);
  let secondAnswer: Awaited<ReturnType<typeof pressDraw>>;
  let secondChain: Chain;
  do {
    await undoDraw(eventId);
    secondAnswer = await pressDraw(page, eventId);
    secondChain = await chainOf(eventId);
  } while (sameChain(firstChain, secondChain));
  expectSameInBothWorlds("The draw's response", secondAnswer, firstAnswer);

  await markDelivered(eventId);

  // A drawn Event, in two worlds where every single pair differs.
  const world = firstChain;
  const otherWorld = reversed(firstChain);
  expect(world.some((pair) => otherWorld.some((other) => sameChain([pair], [other])))).toBe(false);

  await writeChain(eventId, world);
  const drawnPages = await pagesOf(page, eventId, crew);
  await writeChain(eventId, otherWorld);
  expectSameInBothWorlds("A drawn Event's pages", await pagesOf(page, eventId, crew), drawnPages);

  // After a repair: the same person leaves, and a different giver gets the Update in each world.
  const removed = crew[0];
  const inTheLoop = world.some((pair) => pair.giverId === removed.id);
  expect(inTheLoop).toBe(true);
  const giverIn = (chain: Chain) => chain.find((pair) => pair.receiverId === removed.id)?.giverId;
  expect(giverIn(world)).not.toBe(giverIn(otherWorld));

  async function repairAndLook(chain: Chain) {
    await restoreDrawn(eventId, chain);

    await page.goto(`/eventos/${eventId}/pessoas/${removed.id}`);
    await page.getByRole("button", { name: "Tirar do sorteio" }).click();
    const repaired = await actionResponse(() =>
      page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click(),
    );
    await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
    await expect(page.getByText("1 mensagem depois de ajustar o sorteio")).toBeVisible();
    const [update] = await db()
      .select()
      .from(outboxMessages)
      .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.kind, "update")));
    // The test's own check that this world really does have its own giver.
    expect(update.personId).toBe(giverIn(chain));
    const afterRepair = await pagesOf(page, eventId, crew);

    // The Update fails, so the panel offers to resend it, still without saying whose it is.
    await db()
      .update(outboxMessages)
      .set({ state: "failed", errorCode: 131026 })
      .where(eq(outboxMessages.id, update.id));
    const afterFailure = await pagesOf(page, eventId, crew);
    await page.goto(`/eventos/${eventId}`);
    await page.getByRole("button", { name: "Reenviar falhas" }).click();
    const resentUpdates = await actionResponse(() =>
      page.getByRole("alertdialog").getByRole("button", { name: "Reenviar", exact: true }).click(),
    );
    await expect(page.getByRole("button", { name: "Reenviar falhas" })).toBeHidden();

    // The giver in this world resends their own Result, which must look like anyone else's.
    await page.goto(`/eventos/${eventId}`);
    const row = page.getByRole("tabpanel").getByRole("listitem").filter({ hasText: crew[1].name });
    await row.getByRole("button", { name: "Reenviar" }).click();
    const resentResult = await actionResponse(() =>
      page.getByRole("alertdialog").getByRole("button", { name: "Reenviar", exact: true }).click(),
    );
    await expect(row.getByText("Na fila")).toBeVisible();

    return { repaired, afterRepair, afterFailure, resentUpdates, resentResult, afterResend: await pagesOf(page, eventId, crew) };
  }

  const inWorld = await repairAndLook(world);
  const inOtherWorld = await repairAndLook(otherWorld);
  expectSameInBothWorlds("The repair's response", inOtherWorld.repaired, inWorld.repaired);
  expectSameInBothWorlds("The pages after a repair", inOtherWorld.afterRepair, inWorld.afterRepair);
  expectSameInBothWorlds("The pages after a failed Update", inOtherWorld.afterFailure, inWorld.afterFailure);
  expectSameInBothWorlds("The Update resend's response", inOtherWorld.resentUpdates, inWorld.resentUpdates);
  expectSameInBothWorlds("A Result resend's response", inOtherWorld.resentResult, inWorld.resentResult);
  expectSameInBothWorlds("The pages after a resend", inOtherWorld.afterResend, inWorld.afterResend);

  // And plainly: none of what the browser really received, poller refreshes included, speaks of pairs.
  expect(actions().length).toBeGreaterThanOrEqual(8);
  for (const { url, body } of traffic) {
    expect(body, url).not.toMatch(
      /giverId|receiverId|giver_id|receiver_id|drawAssignments|draw_assignments|Você tirou|amigo_secreto_/,
    );
  }
  // Every action's answer holds a page naming people, so the scans above weren't reading empty bodies.
  for (const { body } of actions()) expect(body).toContain(crew[1].name);
});

test("a repaired Event's Updates live only in the count, on no one's row", async ({ page }) => {
  await pressDraw(page, eventId);
  await markDelivered(eventId);

  await page.goto(`/eventos/${eventId}/pessoas/${crew[0].id}`);
  await page.getByRole("button", { name: "Tirar do sorteio" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Tirar", exact: true }).click();
  await expect(page.getByText("1 mensagem depois de ajustar o sorteio")).toBeVisible();

  const rows = page.getByRole("tabpanel").getByRole("listitem");
  await expect(rows).toHaveCount(7);
  await expect(rows.filter({ hasText: /atualiza/i })).toHaveCount(0);
  await expect(rows.filter({ hasText: "Lido" })).toHaveCount(6);
});

test("adjusting the draw says the same whether the absent people drew each other or not", async ({ page }) => {
  test.setTimeout(120_000);
  await pressDraw(page, eventId);
  await markDelivered(eventId);

  // The first six are in the loop. In one world the two absent people sit side by side, in the other apart.
  const loop = crew.slice(0, 6).map((person) => person.id);
  const circle = (order: string[]): Chain =>
    order.map((giverId, index) => ({ giverId, receiverId: order[(index + 1) % order.length] }));
  const together = circle(loop);
  const apart = circle([loop[0], loop[2], loop[1], loop[3], loop[4], loop[5]]);
  const [first, second] = crew;

  async function adjustAndLook(chain: Chain) {
    await restoreDrawn(eventId, chain);
    await page.goto(`/eventos/${eventId}/ajustar`);
    await page.getByRole("checkbox", { name: first.name }).check({ force: true });
    await page.getByRole("checkbox", { name: second.name }).check({ force: true });
    await page.getByRole("button", { name: "Ajustar sorteio" }).click();
    const adjusted = await actionResponse(() =>
      page.getByRole("alertdialog").getByRole("button", { name: "Ajustar", exact: true }).click(),
    );
    await expect(page).toHaveURL(new RegExp(`/eventos/${eventId}$`));
    await expect(page.getByText("2 mensagens depois de ajustar o sorteio")).toBeVisible();
    return { adjusted, pages: await pagesOf(page, eventId, crew) };
  }

  const inTogether = await adjustAndLook(together);
  const inApart = await adjustAndLook(apart);
  // The test's own check that the worlds differ where it matters: one real Update against two.
  const realUpdates = async () =>
    (
      await db()
        .select()
        .from(outboxMessages)
        .where(and(eq(outboxMessages.eventId, eventId), eq(outboxMessages.kind, "update"), eq(outboxMessages.state, "queued")))
    ).length;
  expect(await realUpdates()).toBe(2);
  expectSameInBothWorlds("The adjustment's response", inApart.adjusted, inTogether.adjusted);
  expectSameInBothWorlds("The pages after an adjustment", inApart.pages, inTogether.pages);
});
