import { inspect } from "node:util";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "../src/db";
import { createEvent as createEventCommand } from "../src/domain/events/setup";
import { setPersonOverride } from "../src/domain/overrides";
import { addPeople } from "../src/domain/people/add";
import { correctPersonName } from "../src/domain/people/edit";
import { resetDatabase } from "./helpers/db";
import { addPerson, createEvent } from "./helpers/event-fixtures";

const refuseWrites = async () => {
  await db().execute(sql`
    create function refuse_write() returns trigger language plpgsql as
    $$ begin raise exception 'database is down'; end $$
  `);
  for (const table of [sql`people`, sql`events`]) {
    await db().execute(sql`
      create trigger refuse_write before insert or update on ${table}
      for each row execute function refuse_write()
    `);
  }
};

const allowWrites = async () => {
  await db().execute(sql`drop trigger if exists refuse_write on people`);
  await db().execute(sql`drop trigger if exists refuse_write on events`);
  await db().execute(sql`drop function if exists refuse_write`);
};

/** Next and the tick log whatever a command throws, so this reads it the way a logger does: all of it. */
async function loggedFailureOf(command: () => Promise<unknown>): Promise<string> {
  const failure = await command().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  return inspect(failure, { depth: null });
}

/** Drizzle's message spells out the query's parameters, and here those are what people typed. */
function expectSafeToLog(logged: string, secrets: string[]) {
  expect(logged).not.toContain("params");
  expect(logged).not.toContain("insert into");
  expect(logged).not.toContain("update ");
  for (const secret of secrets) expect(logged).not.toContain(secret);
  // What's left still says what went wrong: the Postgres code of a raised exception.
  expect(logged).toContain("P0001");
}

describe("when the database refuses a write, what gets logged names no one", () => {
  beforeEach(resetDatabase);
  afterEach(allowWrites);

  it("addPeople carries no phone number or name", async () => {
    const event = await createEvent({ stage: "draft" });
    await refuseWrites();

    const logged = await loggedFailureOf(() =>
      addPeople(event.id, { text: "Ana Souza (48) 99999-0001", consent: true }),
    );

    expectSafeToLog(logged, ["5548999990001", "Ana Souza"]);
  });

  it("correctPersonName carries no name", async () => {
    const event = await createEvent({ stage: "closed" });
    const person = await addPerson(event.id);
    await refuseWrites();

    const logged = await loggedFailureOf(() => correctPersonName(event.id, person.id, "Nome Secreto"));

    expectSafeToLog(logged, ["Nome Secreto"]);
  });

  it("setPersonOverride carries no typed name", async () => {
    const event = await createEvent({ stage: "closed" });
    const person = await addPerson(event.id);
    await refuseWrites();

    const logged = await loggedFailureOf(() => setPersonOverride(event.id, person.id, "include", { name: "Nome Secreto" }));

    expectSafeToLog(logged, ["Nome Secreto"]);
  });

  it("createEvent carries no organizer's name", async () => {
    await refuseWrites();

    const logged = await loggedFailureOf(() =>
      createEventCommand({
        name: "Natal da família",
        organizerName: "Organização Secreta",
        variations: ["Amigo Secreto"],
        priceRanges: ["Até R$ 50"],
        deadlineAt: null,
        autoDraw: false,
      }),
    );

    expectSafeToLog(logged, ["Organização Secreta", "Natal da família"]);
  });
});
