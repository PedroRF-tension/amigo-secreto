# Amigo Secreto

Run a Secret Santa over WhatsApp: the admin creates an Event in a mobile-first panel, people answer a WhatsApp Flow, and the system tallies votes, runs the draw and sends results.

Start with `docs/design.md`. `AGENTS.md` has the commands and the rules that are easy to break.

## Run locally

Needs Node 22 and Docker.

```bash
cp .env.example .env.local   # fill in ADMIN_KEY and HEROUI_AUTH_TOKEN; DATABASE_URL=postgres://amigo:amigo@127.0.0.1:55433/amigo
set -a; . ./.env.local; set +a
npm ci
npm run db:up
npm run db:seed -- --reset   # one Event in every stage. Seeds never auto-draw, and their numbers reach no real phone
npm run dev
```

Open http://localhost:3000 and enter `ADMIN_KEY`. With no WhatsApp variables set, the panel shows "WhatsApp não configurado" and blocks sends, and everything else works.

`npm test` runs the pure and real-Postgres tests, on a database of their own. `npm run typecheck && npm run lint` covers the rest.

## The simulator

The simulator replaces Meta over HTTP, so all the real code runs, including signatures and crypto (`docs/adr/0002`). It lives in `dev/simulator/` and never reaches the image.

```bash
npx tsx dev/simulator/flow/dev-env.ts >> .env.local   # once: throwaway WhatsApp values for this machine
```

Add these to `.env.local` too:

```bash
GRAPH_BASE_URL=http://127.0.0.1:3131/v26.0
SIM_WEBHOOK_URL=http://localhost:3000/api/whatsapp/webhook
```

Then start the app and each simulator in its own terminal:

```bash
npm run dev
npm run sim:graph                                     # Graph API on :3131, which sends the webhooks
SIM_APP_URL=http://localhost:3000 npm run sim:flow    # a phone walking the Flow, at http://localhost:3141
```

Faults are scripted per number through the Graph simulator. The scenarios are in `dev/simulator/graph/scenarios.ts`:

```bash
curl -X POST localhost:3131/__sim/script -d '{"scenario":"undeliverable_131026","to":"5548999990001"}'
curl localhost:3131/__sim/sends      # what was sent
curl -X POST localhost:3131/__sim/reset
```

Remove those variables from `.env.local` to see the panel without WhatsApp again.

## The rehearsal

```bash
npm run rehearsal                                  # every spec, at phone and desktop widths, light and dark
npm run rehearsal -- --project=phone-light draw    # the rest goes to Playwright
```

This runs the whole Playwright suite against the production image, including one Event from the wizard to a chain repair with Meta's failures injected (`tests/e2e/rehearsal.spec.ts`). It builds the image, then starts it twice on databases of its own: once wired to both simulators, and once as a fresh install with no WhatsApp and no Events. It uses ports 3170 to 3173 (`REHEARSAL_PORT` moves them), and a skipped test fails the run.

Screenshots of every screen land in `screenshots/`, and server logs in `playwright-report/rehearsal/`.

## Deploy

Production is one container on Coolify at https://amigosecreto.tension.cloud, built from the `Dockerfile`, with a dedicated Postgres 16 beside it. Pushing to `main` deploys: a GitHub webhook starts the build, migrations run when the container starts, and Coolify waits for `/api/health`. Migrations are expand-only, because old code still runs on the new schema during a deploy.

Set these in Coolify, as `.env.example` describes them:

| Variable | When |
|---|---|
| `HEROUI_AUTH_TOKEN` | Build only, passed as a BuildKit secret, so it never reaches the image |
| `DATABASE_URL`, `ADMIN_KEY` | Runtime |
| `WHATSAPP_*` | Runtime. Until all of them are set, sends stay blocked and the Flow endpoint and webhook refuse everything |

Leave `GRAPH_BASE_URL` empty in production, which means Meta's real API. `scripts/meta-assets.mts` connects the app to Meta, and `scripts/flow-ping.mts` sends a signed Flow `ping` to check the deployed endpoint.

## Restore a backup

Coolify takes the scheduled Postgres backups, as custom-format `pg_dump` files. A backup holds everything, including who drew whom, so treat the file as a secret.

1. **Stop the app in Coolify.** Otherwise its jobs keep writing while the data is replaced.
2. **Restore the dump.** Either use **Import Backup** on the database's page in Coolify and review the command it shows, or run this on the server:

   ```bash
   docker exec -i <postgres-container> pg_restore --clean --if-exists --exit-on-error \
     --no-acl --no-owner --username=<user> --dbname=<database> < backup.dmp
   ```

   This replaces the data in that database, so check the target first. A plain `.sql` dump goes through `psql` instead of `pg_restore`.
3. **Start the app, and watch what it sends.** Messages queued when the backup was taken go out again within a minute, and Deadlines that passed in the meantime close their forms, auto-drawing where that's on. To hold sends back, set `WHATSAPP_ACCESS_TOKEN` to empty before starting, which blocks them until you restore it.
4. **Check it.** `/api/health` should answer `{"ok":true,...}` with a recent `lastTickAt`, and the panel should show the Events you expect.

To try a backup without touching production, restore it into a local database:

```bash
docker exec amigo-secreto-postgres-1 createdb -U amigo amigo_restore
docker exec -i amigo-secreto-postgres-1 pg_restore --no-acl --no-owner -U amigo -d amigo_restore < backup.dmp
```

Don't point a server with WhatsApp configured at that copy, because it would send whatever was queued.
