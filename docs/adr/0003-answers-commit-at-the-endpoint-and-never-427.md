# Answers commit at the Flow endpoint, and we never return HTTP 427

An Answer commits in the final `data_exchange` of the Flow endpoint, under a row lock on the Event, so the lock order settles a submit racing a close. The `nfm_reply` webhook never changes answer state: it can't refuse a late submission, it replays for up to 7 days, and it's also emitted by closing a notice screen. It only captures `wa_id`, the business-scoped ID and the profile name.

Closed forms show our own `NOTICE` screens instead of HTTP 427. Meta's 427 disables the button, and the only documented remedy is a new message, which would break reopening a form.

## Consequences

- State is rechecked at every step, because Meta doesn't document whether INIT refires on reopen.
- Routing needs separate entry and mid-flow notice screens: entry screens have no inbound edge. `ENTRY_NOTICE` keeps an edge to `NOTICE` that nothing follows, because Meta refuses a screen connected to nothing.
- No screen sets `refresh_on_back`, so the endpoint gets no BACK. Going back reuses what the phone already has, and the next step rechecks state anyway.
- Anything that moves an Event's stage must hold its row while it does. A plain `UPDATE` on it is enough.
- A final `data_exchange` re-sent after its Answer was saved gets `SUCCESS` again and commits nothing, so a phone that timed out can still complete the Flow while the first Answer stands.
- Issue #8 tests the undocumented behaviors on a real phone.
