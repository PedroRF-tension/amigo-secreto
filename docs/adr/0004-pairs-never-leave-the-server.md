# Who drew whom never leaves the server

The admin may also be a participant, so `draw_assignments` must never reach the UI, logs or serialized page data, for anyone. The panel shows only each person's delivery status and a resend button. Only the code that sends a Result or repairs the chain reads the table, and message parameters are computed at send time rather than stored in the outbox.

## Consequences

- After a chain repair, Updates appear only as an anonymous count with "resend failed", because a per-person status would reveal who drew the removed person.
- `tests/e2e/no-leak.spec.ts` enforces this on what reaches the browser. It compares worlds rather than looking for field names: the same Event under a different chain must send the same bytes, in documents, Flight data and server action responses, so a leak in any form fails it. `tests/draw-secrecy.test.ts` keeps the same promise one layer down on every `npm test`.
- Commands that write the chain never let a database error out as it is, because Drizzle's message spells out the query's parameters, and those are the pairs.
- Commands answer with success or a refusal and nothing else, and Results are queued in the people's order rather than the chain's, since the order sends go out shows in the panel.
