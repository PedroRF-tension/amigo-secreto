# The Meta simulator replaces Meta at the HTTP seam

WhatsApp credentials only arrive at the very end of the project, so everything must be proven without Meta. The seam is HTTP rather than a TypeScript interface: the real Graph client reads `GRAPH_BASE_URL`, and a dev-only simulator acts as Graph API there, posting signed webhooks and encrypted Flow requests to the real routes. All the production code runs, including signature checks and crypto, and going live is configuration plus one assets script.

## Considered options

- **A fake client behind an interface:** simpler, but signature checks, crypto and payload parsing would go untested until the last ticket, where a misreading is most expensive.

## Consequences

- The simulator never goes in the production image.
- It can share our misreadings of Meta's docs, so crypto is cross-checked against Meta's sample code, and what only Meta can prove is listed in issue #8's probe.
