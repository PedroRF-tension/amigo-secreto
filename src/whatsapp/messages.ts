import { and, eq } from "drizzle-orm";
import { schema, type DbOrTx } from "@/db";
import type { MessageKind } from "@/domain/outbox";
import { nameForResult } from "@/domain/people/display-name";
import { formatDeadline } from "@/lib/format";
import { flowInviteMessage, type FlowMessage } from "./flow-message";
import { templateMessage, type TemplateMessage } from "./templates";

const { drawAssignments, people, priceRanges, variations } = schema;

export interface MessageContext {
  tx: DbOrTx;
  event: typeof schema.events.$inferSelect;
  person: typeof schema.people.$inferSelect;
  outbox: Pick<typeof schema.outboxMessages.$inferSelect, "windowOpenedAt">;
  now: Date;
}

export type OutgoingMessage = TemplateMessage | FlowMessage;

export const isFlowMessage = (message: OutgoingMessage): message is FlowMessage =>
  "type" in message && message.type === "flow";

/** Null means the message stopped being needed while it waited, so it's dropped rather than sent. */
export type MessageBuilder = (context: MessageContext) => Promise<OutgoingMessage | null>;

/** Meta's service window is 24 hours. An hour's margin covers a send that takes a while to reach Meta. */
const WINDOW_MS = 23 * 60 * 60_000;

/** Inside the window the person's own message opened, the Form goes free as an interactive message. */
const buildInvite: MessageBuilder = async ({ event, person, outbox, now }) => {
  if (event.stage !== "collecting" || person.answerStatus !== "none" || person.override === "exclude") return null;
  const windowOpen = outbox.windowOpenedAt && now.getTime() - outbox.windowOpenedAt.getTime() < WINDOW_MS;
  if (windowOpen) return flowInviteMessage(event, person);
  return templateMessage(
    "amigo_secreto_confirmacao_r5",
    {
      organizador: event.organizerName,
      evento: event.name,
      prazo: event.deadlineAt ? formatDeadline(event.deadlineAt) : null,
    },
    { flowToken: person.flowToken },
  );
};

async function optionLabel(tx: DbOrTx, options: typeof variations | typeof priceRanges, id: string | null) {
  if (!id) return null;
  const [option] = await tx.select({ label: options.label }).from(options).where(eq(options.id, id));
  return option?.label ?? null;
}

/**
 * What a giver needs to hear, read from the chain as it stands right now. One of only two places that
 * read who drew whom: the other is chain repair. Null means they're no longer in the Draw.
 */
async function currentTarget({ tx, event, person }: MessageContext) {
  if (event.stage !== "drawn" || person.removedFromDrawAt) return null;

  const [target] = await tx
    .select({
      nameOverride: people.nameOverride,
      fullName: people.fullName,
      observation: people.observation,
    })
    .from(drawAssignments)
    .innerJoin(people, eq(people.id, drawAssignments.receiverId))
    .where(and(eq(drawAssignments.eventId, event.id), eq(drawAssignments.giverId, person.id)));
  if (!target) return null;

  return {
    evento: event.name,
    nome: nameForResult(target),
    variacao: await optionLabel(tx, variations, event.chosenVariationId),
    faixa: await optionLabel(tx, priceRanges, event.chosenPriceRangeId),
    observacao: target.observation,
  };
}

const buildResult: MessageBuilder = async (context) => {
  const values = await currentTarget(context);
  return values && templateMessage("amigo_secreto_resultado_r5", values);
};

/** Reuses the Result's template, marked in the Event's name: Meta classified a separate one as MARKETING. */
const buildUpdate: MessageBuilder = async (context) => {
  const values = await currentTarget(context);
  return values && templateMessage("amigo_secreto_resultado_r5", { ...values, evento: `${values.evento} (atualizado)` });
};

const buildLeftOut: MessageBuilder = async ({ tx, event }) => {
  if (event.stage !== "drawn") return null;
  return templateMessage("amigo_secreto_fora_r5", {
    evento: event.name,
    variacao: await optionLabel(tx, variations, event.chosenVariationId),
  });
};

/**
 * Who starts the reveal, to someone still in the chain, read at send time. Dropped if the starter left, or
 * a new one was drawn and isn't announced yet: that announcement queues its own messages.
 */
const buildStarter: MessageBuilder = async ({ tx, event, person }) => {
  if (event.stage !== "drawn" || !event.starterPersonId || !event.starterAnnouncedAt || person.removedFromDrawAt) {
    return null;
  }
  const [starter] = await tx
    .select({ nameOverride: people.nameOverride, fullName: people.fullName, removedFromDrawAt: people.removedFromDrawAt })
    .from(people)
    .where(and(eq(people.id, event.starterPersonId), eq(people.eventId, event.id)));
  if (!starter || starter.removedFromDrawAt) return null;
  return templateMessage("amigo_secreto_inicio", { evento: event.name, nome: nameForResult(starter) });
};

/**
 * How each kind of outbox row becomes a message, computed at send time because parameters are never
 * stored (docs/adr/0004).
 */
export const MESSAGE_BUILDERS: Record<MessageKind, MessageBuilder> = {
  invite: buildInvite,
  result: buildResult,
  update: buildUpdate,
  left_out: buildLeftOut,
  starter: buildStarter,
};
