# What going live on WhatsApp taught us

Issue #8 ran the undocumented behaviors against real Meta and one real phone. This records what came back, so nobody has to rediscover it.

## Template categories

Meta can show UTILITY when a template is submitted and still finish it as APPROVED MARKETING, so only the final state counts. Deleted names can't be reused for a while.

The first invite wording, `amigo_secreto_atualizacao` and `amigo_secreto_alteracao` all finished as MARKETING. Plain transactional wording then passed, so we expected rich formatting to be the next risk and tested it: 15 versions of the three templates, adding line breaks and bold, then italic and a footer, then a text header or an image header, then emojis.

Within about 30 minutes Meta had approved 14 of the 15 as UTILITY, including the richest versions with an image header and emojis. The last one, `amigo_secreto_fora_r5`, stayed pending for over 13 hours and had been approved by 2026-11-09, so a slow review doesn't mean trouble. This suggests wording decides the category rather than formatting, though 15 templates on one account don't prove it.

We send the richest version, step 5 of the experiment, whose names end in `_r5`. The result's secret stays out of the header and the opening lines, because those show on a lock screen.

## Consequences

- Meta can still move an approved template later, with `correct_category` as the early sign. `scripts/meta-assets.mts` stops with exit 2 if any template it reports isn't UTILITY.
- Meta documents escalating restrictions for accounts "consistently misclassifying marketing templates as utility": a warning, then a utility volume cap, then every utility template moved to MARKETING for 7 to 30 days. The docs don't say whether a reclassification during first review counts. Reword carefully rather than resubmitting in bulk.
- An image header's banner has to stay publicly reachable at `/whatsapp/template-header.jpg`, because Meta fetches it at send time.
- A published Flow can be edited in place and keeps its ID: upload, then publish again. Meta's guide says messages already sent keep the old Flow JSON, so a rollout should expect old invites to fail until a reminder goes out. See "Changing the Flow" in `docs/design.md`.
- `scripts/flow-draft.mts` validates on a separate draft. Its plain preview link and per-screen links work without `interactive=true`, which would also need a `phone_number` and `flow_token`.
- `wa_id` drops the Brazilian ninth digit (`554899990001` for `+5548999990001`). Correlating by wamid and by `phone_key` both handle this.

## Live probe

| Check | Result |
|---|---|
| Category Meta assigns the invite | UTILITY, after the rewording above |
| Meta publishes `flow.json` with both entry screens | Yes, no validation errors |
| Data API 4.0 requests decrypt as documented | Yes: signed ping OK, unsigned request refused with 432 |
| `nfm_reply` shape, `wa_id` | Captured as expected on the owner's phone |
| INIT on reopen | Not yet recorded |
| Button after submitting | Not yet recorded |
| Reopen brings buttons back | Not yet recorded |
| WhatsApp Web behavior | Not yet recorded |
| An invite sent before a Flow update opens the old Flow JSON | Not yet recorded |
