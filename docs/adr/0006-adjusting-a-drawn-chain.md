# Adjusting a drawn chain: counts decide, and the Update count is padded

At the gift exchange some people don't come and others turn up late, so after the draw the admin takes absent people out and brings latecomers in, in one step. Whoever drew someone present keeps them. Each run of absent people leaves a gap after its giver. Latecomers fill those gaps, as many as there are absent people, and a gap takes several when absent people sat together.

A latecomer beyond the number absent can't fit without someone present changing, because in one loop everyone gives exactly once. A separate loop of latecomers would change nobody, but it can't hold a single extra person. With two, they'd draw each other, and it would put a dead end in the reveal. So the admin picks volunteers, such as themselves or someone who hasn't bought a gift yet. Extra latecomers go after them, and they're the only present people to get a new target. Picking someone else tells the admin that person drew a latecomer, which the page says before they confirm.

Every decision the admin sees depends on counts only, never on the chain:

- Volunteers are needed when latecomers outnumber the absent people. Gaps would be the natural measure, but asking only when latecomers outnumber gaps would show whether two absent people drew each other.
- How many givers really change does depend on the chain. Two absent people who drew each other leave one gap and change one giver, and apart they change two. So the command records exactly (absent + volunteers used) Updates. The real ones go to the givers who changed. The rest are inserted already dropped, as `failed` with `not_needed`, the same as any message that stopped being needed. Nobody receives a duplicate, and they never count as failures to resend. When everyone in the chain is absent, the latecomers are simply drawn afresh.

## Consequences

- `countUpdates` counts dropped rows in its total and leaves them out of `failed`.
- The adjust page previews the same count before the admin confirms.
- The failed count is still bounded by the real Updates, so a failure could narrow things slightly. It takes a send failing to show anything.
- The Starter isn't a pair, so the panel shows their name. They're drawn from the chain's givers only, which reads one side of the table.
- `tests/e2e/no-leak.spec.ts` adjusts in two worlds, with the absent people side by side and apart, and the responses and pages must match.
