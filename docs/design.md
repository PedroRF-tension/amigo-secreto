# Amigo Secreto: system design and build plan

## Context

A hobby Secret Santa tool. One admin creates events in a mobile-first panel, and participants only ever use WhatsApp: a utility template with a WhatsApp Flow collects their name, votes and observation. The system tallies votes, runs the draw and sends results.

WhatsApp credentials only arrive at the very end, so everything is built and proven against a local Meta simulator, and the real integration is the final ticket.

## Architecture

```
Admin (phone/desktop) ──> Next.js app ──> Postgres (dedicated, Coolify)
                          amigosecreto.tension.cloud
                            ├ panel + server actions (key-protected)
                            ├ POST /api/whatsapp/webhook   statuses, nfm_reply
                            ├ POST /api/whatsapp/flow      encrypted Flow endpoint
                            └ pg-boss in-process           outbox sends, 1-min sweep
Meta Cloud API <── plain fetch, base URL from GRAPH_BASE_URL (the simulator seam)
```

| Area | Choice |
|---|---|
| App | Next.js 16 standalone, one container, pg-boss started from `src/instrumentation.ts` |
| UI | HeroUI v3 + HeroUI Pro, Tailwind v4, pt-BR only, light and dark, deep green with a warm red accent |
| Data | Postgres 16, Drizzle, zod |
| Tests | Vitest, real Postgres for race tests, Playwright for phone and desktop screenshots |
| Hosting | Coolify project via API, same deploy pattern as unimestre-dash: per-repo deploy key, GitHub push webhook, Dockerfile, `/api/health`, 512 MB |
| DNS | Wildcard already resolves to this VPS, so no change |
| Meta | New WABA + new app in the owner's verified portfolio, Graph API v26.0 (env-configurable) |

Main screens use Pro `Stepper` (wizard and stage header), `ListView` + `ActionBar` (participants), `KPI` and `EmptyState`. A person's details have their own page. `DESIGN.md` records the theme.

Adapt from `unimestre-dash`: `src/lib/admin/*` (key auth, rate limit), `src/lib/queue.ts` and `src/lib/startup.ts` (pg-boss; drop the `worker` flag), `Dockerfile`, `src/proxy.ts`.

## Event lifecycle

`draft` → `collecting` (send form, needs ≥2 people; or the first join by link) → `closed` (deadline or manual; can reopen) → `drawn`

## Rules

**Setup.** Variations, price ranges in ascending order, optional deadline, auto-draw toggle (needs a deadline), organizer name. Titles are limited to 30 characters, with at most 20 variations and 20 price ranges (Flow limits). After invites go out, the deadline can always change and options can be added or renamed, but an option with votes can't be removed. Adding an option warns how many people already answered, since they can't tick it.

**Adding people.** Bulk paste, assumes +55, optional panel-only name, dedupes numbers with and without the 9th digit. A consent checkbox is required, and the panel offers a copyable heads-up for the group. People added while collecting are invited immediately.

**Joining by link.** The admin can turn on a Join link while the Event is in `draft` or `collecting`. It is a `wa.me` link to our number, shown as a URL and a QR code, with `Quero participar do amigo secreto <Event> #CODE` typed in. Sending it reaches the webhook as an inbound text, which adds the person under the Event lock (deduped by `phone_key`, so the 9th digit doesn't matter), with their WhatsApp profile name as the panel label and the message as their consent. Their invite goes out at once as an interactive Flow message inside the service window their message opened, so it's free. After 23 hours the worker falls back to the template. Nobody waits for the admin: in a draft, the first join opens the form as "Enviar formulário" would, inviting everyone already listed, unless the deadline has passed. Inbound wamids are deduped in `inbound_messages`. A code that matches no link gets a short "link no longer active" reply, and texts without a code are ignored. See `docs/adr/0007`.

**Form.** One shared Flow, with options served per event by the endpoint and identified by a per-person random `flow_token`:
`NAME → VARIATIONS → PRICE_RANGE → OBSERVATION → SUCCESS`
- Someone who doesn't want in simply doesn't answer. There's no decline option: the owner removed it after the live test.
- A real answer gets a WhatsApp confirmation and the reply is marked as read, inside the service window the reply opens. Replays can't send a second one.
- `VARIATIONS` is skipped if there is only one Variation, and answering ticks it. `PRICE_RANGE` is skipped if there is only one Price Range. The Footer counts only the screens shown.
- Branches are limited per screen. Meta's draft validation accepted 12 across the whole routing model.
- `NOTICE` / `ENTRY_NOTICE` show dynamic text for "closed" or "already answered". We never use HTTP 427, because it disables the button and would break reopening.
- The first INIT sets "opened". Unknown tokens (builder preview) are ignored.
- `OBSERVATION` states that your name and observation go to whoever draws you. It doubles as the review, because answers are final: people see what they're sending and what their ticks mean for them, without an extra tap.
- Nothing an admin or a person typed reaches a `markdown: true` component, because Meta documents no way to escape markdown. It goes in plain components, emphasized with `font-weight`, so markdown characters stay literal. The simulator's lint refuses anything else.
- The banner's source is `src/whatsapp/flow/assets/banner.svg`. `dev/simulator/flow/render-banner.mts` renders it and embeds it in `flow.json`, the one file Meta receives.

**Answers.** The first submission is final, so there's no prefill. It commits in the final `data_exchange` under an event-row lock, which settles a submit racing a close. State is rechecked at every step because INIT may not refire. `nfm_reply` never changes state; it only captures `wa_id`, the business-scoped ID and the profile name.

**Close.** A one-minute DB sweep, not per-event jobs, so deadline edits and missed ticks fix themselves. Reopening needs a future or empty deadline, and old buttons work again.

**Tally (pure, recalculated live).**
- Approval vote on variations. Price votes count only from people in the winning variation. While the variation is undecided, the panel shows a provisional count from everyone in the tied variations, which decides nothing.
- Overrides are stored apart from the tally, survive a reopen, and are flagged if they disagree with it. Price recalculates against an overridden variation.
- Ties: the admin picks. With auto-draw, a random variation and the lowest tied price range, persisted.
- One `override` field per person (`include | exclude | null`). Excluded votes are filtered, not deleted, so undoing restores them.

**Draw.** Single loop, using a CSPRNG. Auto-draw runs only on the deadline path and honors preset overrides. With fewer than 2 eligible people or no winner, the event stays `closed` with a panel banner. Pairs never appear in the UI or logs, and a test enforces this.

**After the draw.** "Ajustar sorteio" takes absent people out and brings latecomers in, in one step, and the chain stays one loop. Each run of absent people leaves a gap after its giver. Latecomers fill those gaps, as many as there are absent people (a gap takes several when absent people sat together). Latecomers beyond the number absent go after volunteers the admin picks, such as themselves or someone who hasn't bought a gift yet, because someone present has to give to them. The panel asks for volunteers based on counts alone. A gap nobody fills closes. Givers whose target changed get an Update, using the current target read at send time, and latecomers get a Result. Latecomers are typed in by the admin with the name their giver will receive, and join without the Form. The chain can't drop below 2 people. Updates appear only as an anonymous count with "resend failed", because a per-person status would reveal who drew whoever left. That count is padded to the number absent plus the volunteers used, see `docs/adr/0006`. The person page's "Tirar do sorteio" is the same command with one absent person.

**Who starts.** "Sortear quem começa" draws someone from the chain with the CSPRNG, or the admin picks someone from the chain by name. Either way, only the admin sees them until "Avisar todos" sends the Starter notice to everyone in the chain. Drawing or picking again takes an announcement back, and a queued notice whose starter left is dropped. Latecomers who join after the announcement get it too.

**Delivery tracking.** Per person: sent, delivered, read, failed, opened, completed.
- The outbox row is inserted in the same transaction as the state change, and its ID is sent as `biz_opaque_callback_data`.
- Statuses are stored append-only and the state is derived by rank, so duplicates and reordering are harmless. Read implies delivered, and a missing read shows as unknown.
- 131026 shows as "couldn't deliver", not "not on WhatsApp". 131056 retries with a delay.
- Global failures (auth, payment, Flow blocked or throttled, template paused) pause the queue and show a banner.

**Security.** Signature checks on raw bytes fail closed if the secret is unset. Keys and tokens live only in env vars. No names or observations in logs.

## Templates (UTILITY, pt_BR)

| Name | Body |
|---|---|
| `amigo_secreto_confirmacao_r5` | Image header, footer. Bold title; event, organizer and closing date on their own lines with emojis; "Use o botão abaixo para confirmar." Flow button "Responder". |
| `amigo_secreto_resultado_r5` | Image header, footer. Bold title, then who they drew, Variation, Price Range and observation on separate lines with emojis. The name stays out of the header and opening lines, so a lock screen can't show it. |
| `amigo_secreto_fora_r5` | Image header, footer. Bold title, the chosen Variation with emojis, and why they are out of this round. |
| `amigo_secreto_inicio` | Image header, footer. Bold title, the Event and who starts the reveal, then how the reveal goes round. Sent to everyone in the chain when the admin announces the starter. |
| `amigo_secreto_recebida` | Footer, no header. Bold title and that their Answer was registered. A sweep sends it when an Answer has no confirmation after 5 minutes, because the phone timed out and no `nfm_reply` came, so no service window is open. Only before the draw. |

An Update reuses `amigo_secreto_resultado_r5`, with `{{evento}}` as `<event name> (atualizado)`, because Meta classified a separate update template as MARKETING.

Parameters are sanitized (no newlines, never empty): "Sem observações" and "sem prazo definido" fill the blanks. At the Oct 2026 rate of R$0.035 per utility message, a 20-person event costs about R$1.40.

## Building without Meta

The seam is HTTP, not a TypeScript interface. A dev-only simulator (never in the image) acts as Graph API at `GRAPH_BASE_URL` and posts signed webhooks and encrypted Flow requests to the real routes. It must:
- Reject sends that break the shared template registry, including empty parameters.
- Lint `flow.json` limits and routing, and validate responses against declared screen data.
- Walk the Flow in a phone-like view, with toggles for INIT refire and `complete`.
- Script duplicates, reordering, a status before the send response, skipped `delivered`, 131026, 131056, 132069 and 5xx.
- Cross-check crypto against Meta's sample `encryption.js`, so a shared misreading can't pass.

Before go-live, production shows "WhatsApp não configurado" and blocks sends, while the rest of the panel works.

`npx tsx --env-file=<creds> scripts/meta-templates.mts` submits a new template from the registry and touches nothing else. Rerun it to see Meta's decision.

Only Meta can truly validate Flow JSON. `npx tsx --env-file=<creds> scripts/flow-draft.mts` uploads `flow.json` to a separate draft Flow that is never published, then prints Meta's validation errors and preview links.

## Changing the Flow

Meta's lifecycle guide says messages already sent keep the Flow JSON version they were sent with, and only messages sent after the next publish get the new one. The endpoint can't tell which version a phone holds, since INIT doesn't say. So any change to screen IDs or screen data strands the invites already out: they open to WhatsApp's generic error until the person gets a new invite. No Answer is lost or half-saved, because an unknown screen commits nothing.

The order that hurts least:

1. Validate on the draft, with `scripts/flow-draft.mts`.
2. Publish the Flow, with `scripts/meta-assets.mts`. Old invites still pair with the old endpoint and keep working. An invite sent from here until the deploy finishes errors until then, and works after.
3. Deploy the endpoint straight away, without adding people or sending reminders in between.
4. Send a reminder on every Event in `collecting`. It reaches everyone who hasn't answered, with the new Flow.

## Tickets

GitHub Issues on private repo `PedroRF-tension/amigo-secreto`. The issues are the source of truth for scope and blocking links.

| # | Ticket | Blocked by |
|---|---|---|
| #1 | Deployed skeleton | none |
| #2 | Event setup and adding people | #1 |
| #3 | Invites and delivery tracking | #1 |
| #4 | Form answers | #1 |
| #5 | Close and tally | #1 |
| #6 | Draw and results | #3, #5 |
| #7 | Rehearsal and polish | #2, #3, #4, #6 |
| #8 | Go live on WhatsApp | #7 + the owner's credentials |

## Verification

- **Pure tests:** `tally`, `draw`, `repair`, `flowStep`.
- **Real Postgres:** submit racing a close, reopen, auto-draw, repair, webhook before commit.
- **Simulator end to end:** create → invite → answer → close → tally → draw → repair, with injected faults.
- **Visual:** Playwright screenshots at phone and desktop widths, light and dark.
- **Deployed:** health check on the domain, and a signed Flow `ping` through Traefik.
- **Live probe (ticket 8), on one real phone.** Results are in `docs/adr/0005`:

| Check | If it goes the other way |
|---|---|
| Category Meta assigns the invite | MARKETING: stop, the owner decides |
| INIT on reopen | No refire: already handled by rechecking each step |
| Button after submitting | Disabled: fine, answers are final |
| Reopen brings buttons back | If not: resend gives a fresh button |
| WhatsApp Web behavior | Unsupported: add a note in the panel |
| `nfm_reply` shape, `wa_id` | Adjust the parser |
| Meta publishes `flow.json`, with two entry screens joined by the unused `ENTRY_NOTICE → NOTICE` edge | Rework the routing before anything else |
| Data API 4.0 requests decrypt as documented for 3.0 | Set `data_api_version` to 3.0 in `flow.json` |
| An invite sent before a Flow update still opens the old Flow JSON, as Meta's lifecycle guide says | If it gets the new one, the publish-first order in "Changing the Flow" errors for everyone until the deploy lands, so deploy first instead |

## Accepted risks

- Organizer-added numbers don't clearly meet WhatsApp's opt-in rule. People who join by link wrote to us first, which does. The consent step lowers the risk but doesn't remove it, and enforcement can reach the whole portfolio.
- Passing a name and observation to another participant could literally breach the policy against sharing chat information. The form states it openly, but that may not fully resolve it.
- Meta may approve the invite as MARKETING, at about 9x the price and with possible non-delivery. We find out at ticket 8.

## Defaults

- A single admin key covers all events, with a 30-day session so the admin isn't retyping it on a phone.
- Manual close always goes to review. Only the deadline path auto-draws.
- The admin can correct a person's name and remove someone who hasn't answered (for wrong numbers).
- People excluded by the admin get no message.
- Deleting an event permanently deletes all its data.
- The panel refreshes by polling on the event page, not SSE.
