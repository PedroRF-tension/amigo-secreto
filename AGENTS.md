<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Amigo Secreto

A Secret Santa tool: one admin runs events in a mobile-first panel, and participants only ever use WhatsApp. The full design is in `docs/design.md`, the vocabulary in `GLOSSARY.md`, decisions in `docs/adr/`, the look in `DESIGN.md`.

## Rules that are easy to break

- **Pairs are secret.** `draw_assignments` must never reach the UI, logs or serialized page data, not even for the admin. See `docs/adr/0004`. After changing an Event page or a panel action, run `BASE_URL=... npx playwright test no-leak` against a production build.
- **Everything is pt-BR in the UI.** Code and docs are in English, using the glossary's terms.
- **Tests and dev run against the simulator.** The app is live on real Meta, but everything local goes through `GRAPH_BASE_URL`. See `docs/adr/0002`. Real credentials stay out of `.env.local`, and subagents never get them.
- **Runtime env is absent at build.** The Docker build has no `ADMIN_KEY` or `DATABASE_URL`, so a page that reads env must be dynamic (`await connection()`), or Next prerenders whatever the missing env produced. `requireAdmin()` already does this. Local builds hide this bug because Next loads `.env.local`.
- **Migrations are expand-only.** Old code still runs on the new schema during a rolling deploy.
- **UI:** load the `heroui-react-pro` and `heroui-pro-design-taste` skills, and check real component APIs with the `heroui-pro` MCP before using one. Check screens at phone width first.

## Working in this repo

```bash
npm run db:up        # local Postgres on port 55433
npm run db:seed -- --reset   # one Event in every stage
npm run dev
npm test             # needs db:up; pure and real-Postgres tests
npm run typecheck && npm run lint
SIM_APP_URL=http://localhost:3000 npm run sim:flow   # walk the Flow at :3141; `dev/simulator/flow/server.ts` has the setup
npm run rehearsal    # the whole Playwright suite on the production image, with both simulators; a skipped test fails it
```

In a git worktree, `.env.local` doesn't exist and `node_modules` is empty. Create a dev-only `.env.local` from `.env.example`, because the main checkout's holds production values and must not be copied, then run `set -a; . ./.env.local; set +a; npm ci`, since HeroUI Pro needs `HEROUI_AUTH_TOKEN` to install. Tests get their own database per checkout, so parallel worktrees don't collide. Don't write closing keywords such as "closes #3" in commit messages: GitHub closes the issue when the commit reaches `main`, before anyone has verified it. Use a free `PORT` for `next dev`. After routes move, delete `.next/types` and `.next/dev/types` in an old checkout, because `tsconfig.json` includes them and typecheck fails on leftovers.

The Event page has one server component per area under `eventos/[id]/_areas/`, so parallel work rarely touches the same file. The dev-only simulator lives in `dev/simulator/` and never reaches the image; `.dockerignore` drops `tests` with it, because `next build` typechecks every test that imports it. New minute-based work goes in `SWEEPS` in `src/jobs/tick.ts`. What happens around the Flow is recorded in the `flow_traces` table for 30 days, with no personal data, because `docker logs` are lost on every deploy. Test at the highest seam available: pure functions for logic, domain commands against real Postgres for races. Run Playwright against a production build or the image (`npm run rehearsal`, which accepts Playwright's arguments), because dev mode hides real bugs: a stuck form validation that locked people out after a wrong key passed in dev and failed in production.

## Agent skills

### Issue tracker

GitHub Issues on `PedroRF-tension/amigo-secreto`, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, with label strings equal to their names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
