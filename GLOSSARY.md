# Glossary

UI terms are in pt-BR; code and docs use the English term.

| Term | pt-BR | Meaning |
|---|---|---|
| Event | Evento | One Secret Santa, from setup to draw |
| Stage | Etapa | Where an Event is: `draft` → `collecting` → `closed` → `drawn`. `closed` can reopen to `collecting` |
| Organizer | Organização | The name shown on invites. Not an account: there's one admin |
| Variation | Variação | A flavor of the game people can accept, such as "Inimigo Secreto" |
| Price Range | Faixa de preço | An option people vote for, ordered ascending |
| Person | Pessoa | Someone added to an Event by phone number |
| Join link | Link de entrada | A WhatsApp link, also as a QR code, that opens a chat with us and a message carrying the Event's code typed in. Sending it adds the person. Turning it off or making a new one retires the old code |
| Invite | Convite | The template message carrying the Flow button. Reminders are invites too |
| Form | Formulário | The WhatsApp Flow a person fills in |
| Answer | Resposta | A person's first form submission, which is final |
| Tick | Marcação | An approval of a Variation |
| Tally | Apuração | The live count deciding the winning Variation and Price Range |
| Winner override | Escolha manual | The admin's pick of a Variation or Price Range, kept apart from the Tally |
| Person override | Incluir / excluir | The admin's decision about one person, which beats their Answer |
| Eligible | Participa | Who enters the draw: force-included, or answered and ticked the winner, and not excluded |
| Draw | Sorteio | The single closed loop through everyone eligible |
| Giver / Receiver | Quem tira / quem é tirado | The two sides of a pair. Secret |
| Result | Resultado | The message telling a giver who they drew |
| Left-out notice | Aviso de fora | The message to someone who answered but didn't tick the winner |
| Chain repair | Ajustar sorteio | Changing the chain after the draw, in one step: absent people leave, latecomers join, and it stays one loop. Only the givers of absent people and any volunteers get a new target |
| Absent | Não veio | Someone taken out of the chain by a chain repair. They get no message |
| Latecomer | Quem entra | Someone added to the chain by a chain repair: a new number, or someone in the Event who wasn't in the chain. They get a Result |
| Volunteer | Quem tira quem entra a mais | Someone present the admin picks to take a latecomer beyond the number absent. The only present people whose target changes for a latecomer |
| Update | Atualização | The message a giver gets after a chain repair. It reuses the Result's template, with "(atualizado)" after the Event's name |
| Starter | Quem começa | The person drawn, or picked by the admin, from the chain to open the reveal at the gift exchange. Not a secret |
| Starter notice | Aviso de quem começa | The message telling everyone in the chain who starts, sent only when the admin confirms |
| Outbox | Fila de envio | Rows for messages we mean to send, written with the state change that caused them |
| Sweep | Varredura | Minute-based work that fixes what it finds in the database |
| Simulator | Simulador | The dev-only stand-in for Meta's API |
