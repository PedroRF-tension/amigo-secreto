# Joining by message, not by a typed number

The owner wanted a link people open to add themselves, instead of the admin pasting numbers. The first idea was a public page where people type their number, after which we send them the Invite template.

## Decision

The Join link is a `wa.me` link to our number, also shown as a QR code, with a message carrying the Event's code typed in. There is no page in between. Sending the message adds the person, and we reply at once with the Form as an interactive Flow message inside the service window the message opened. In a draft, the first join opens the form for everyone, so people never wait on the admin.

## Why

- **The number is proven theirs.** A typed number can have a typo, which sends our message to a stranger. A message can only come from the phone that sent it.
- **The link can't be abused.** With a typed number, anyone holding the link could make us message any number, at our cost and against our quality rating. Here, all anyone can do is add themselves.
- **It's real opt-in.** The person wrote to us first. That's what WhatsApp's policy asks for, unlike numbers the organizer added (see "Accepted risks" in `docs/design.md`).
- **The reply is free.** Inside the service window an interactive message isn't billed, and no template is involved.
- **No public page.** Nothing new to keep secret or rate-limit, and one step fewer for the person.

## Costs

- The webhook now handles inbound texts, deduped by wamid in `inbound_messages`, since Meta redelivers.
- The outbox sends a second message type. An invite carries `window_opened_at`, and after 23 hours it falls back to the template, so a paused queue still works.
- The simulator accepts interactive Flow sends, refuses them with 131047 outside a window, and posts inbound texts at `/__sim/inbound`.
- A turned-off or replaced code can't tell which Event it was, so it gets a generic "link no longer active" reply.
- The page could have shown a consent line before the person acts. Sending the message is the consent, and the Form still states that a name and observation go to whoever draws them.
