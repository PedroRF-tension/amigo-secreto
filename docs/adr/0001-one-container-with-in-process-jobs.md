# One container, with pg-boss running in-process

The panel, the Meta webhook, the Flow endpoint and pg-boss all run in one Next.js process, started from `src/instrumentation.ts`. The sibling project `unimestre-dash` runs a separate worker because its jobs last minutes and deploys killed them. Here jobs take seconds (send a message, close a form, run a draw), and pg-boss retries them after a restart, so a second Coolify app would add work for very little.

Time-based work is a one-minute sweep over the database rather than per-event scheduled jobs, so a deadline edit needs no rescheduling and a missed tick fixes itself.

## Consequences

- Next's own SIGTERM handler exits without waiting for ours, so production sets `NEXT_MANUAL_SIG_HANDLE=true` and `src/jobs/start.ts` handles the signal: a short drain for in-flight requests, then a graceful pg-boss stop. Proven against the standalone build: exit code 0 in about 1.5 s.
- pg-boss connects with its own small pool, using the same database.
