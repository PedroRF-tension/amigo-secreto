import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

/** The Event lifecycle: draft → collecting → closed → drawn (closed can reopen to collecting). */
export const eventStage = pgEnum("event_stage", ["draft", "collecting", "closed", "drawn"]);
export const closeReason = pgEnum("close_reason", ["deadline", "manual"]);
/** A person's own answer to the form. Only the first submission counts. */
export const answerStatus = pgEnum("answer_status", ["none", "participating", "declined"]);
/** The admin's decision about a person, which beats their answer. */
export const personOverride = pgEnum("person_override", ["include", "exclude"]);
export const messageKind = pgEnum("message_kind", ["invite", "result", "update", "left_out", "starter"]);
export const outboxState = pgEnum("outbox_state", ["queued", "sent", "failed"]);
export const flowTraceKind = pgEnum("flow_trace_kind", ["request", "reply", "client_error", "meta_alert"]);

export const events = pgTable("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  organizerName: text("organizer_name").notNull(),
  stage: eventStage("stage").notNull().default("draft"),
  /** Optional. A one-minute sweep closes Events past this moment. */
  deadlineAt: timestamp("deadline_at", { withTimezone: true }),
  /** Only honored on the deadline path; a manual close always goes to review. */
  autoDraw: boolean("auto_draw").notNull().default(false),
  invitesSentAt: timestamp("invites_sent_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closeReason: closeReason("close_reason"),
  drawnAt: timestamp("drawn_at", { withTimezone: true }),
  /** The admin's picks, kept apart from the Tally so they survive a reopen. */
  variationOverrideId: uuid("variation_override_id"),
  priceRangeOverrideId: uuid("price_range_override_id"),
  /** Frozen when the draw runs, including any random tie-break. */
  chosenVariationId: uuid("chosen_variation_id"),
  chosenPriceRangeId: uuid("chosen_price_range_id"),
  /** Why an auto-draw could not run. Shown as a panel banner until resolved. */
  autoDrawBlockedReason: text("auto_draw_blocked_reason"),
  /**
   * Who starts the reveal at the gift exchange, drawn from the chain after the draw. Not a secret: it says
   * nothing about who drew whom. Nobody hears it until the admin announces it.
   */
  starterPersonId: uuid("starter_person_id"),
  starterAnnouncedAt: timestamp("starter_announced_at", { withTimezone: true }),
  /**
   * The Join link's code, carried in the message people send to join. Null means the link is off, and turning
   * it on again makes a new code, so an old link stops working.
   */
  joinCode: text("join_code").unique(),
  createdAt: createdAt(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const variations = pgTable(
  "variations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** Flow option titles are limited to 30 characters. */
    label: varchar("label", { length: 30 }).notNull(),
    position: integer("position").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("variations_event_idx").on(t.eventId, t.position)],
);

export const priceRanges = pgTable(
  "price_ranges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    label: varchar("label", { length: 30 }).notNull(),
    /** Ascending: position decides what "lowest" means in a tie. */
    position: integer("position").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("price_ranges_event_idx").on(t.eventId, t.position)],
);

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    /** What we send to, normalized to E.164 digits. */
    phone: text("phone").notNull(),
    /** 55 + area code + last 8 digits, so a number with and without the 9th digit is one person. */
    phoneKey: text("phone_key").notNull(),
    /** Unguessable, identifies this person in the Flow endpoint. */
    flowToken: text("flow_token").notNull().unique(),
    /** Set at add time. Shown only until the person answers with their own name. */
    panelName: text("panel_name"),
    /** A correction or the name typed on a forced include. Beats everything else. */
    nameOverride: text("name_override"),
    fullName: text("full_name"),
    observation: text("observation"),
    answerStatus: answerStatus("answer_status").notNull().default("none"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    openedAt: timestamp("opened_at", { withTimezone: true }),
    /** Set when the WhatsApp confirmation of their Answer goes out, so a replayed webhook can't send another. */
    confirmationSentAt: timestamp("confirmation_sent_at", { withTimezone: true }),
    /** Restrict: an option with votes can't be removed. */
    priceVoteId: uuid("price_vote_id").references(() => priceRanges.id, { onDelete: "restrict" }),
    override: personOverride("override"),
    consentAt: timestamp("consent_at", { withTimezone: true }).notNull(),
    /** Captured from nfm_reply. Never used to decide answer state. */
    waId: text("wa_id"),
    businessScopedId: text("business_scoped_id"),
    profileName: text("profile_name"),
    /** Set when chain repair takes this person out after the draw. */
    removedFromDrawAt: timestamp("removed_from_draw_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("people_event_phone_key_idx").on(t.eventId, t.phoneKey),
    index("people_event_idx").on(t.eventId),
  ],
);

export const variationVotes = pgTable(
  "variation_votes",
  {
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    /** Restrict: an option with votes can't be removed. */
    variationId: uuid("variation_id")
      .notNull()
      .references(() => variations.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.personId, t.variationId] })],
);

/**
 * One row per message we mean to send, inserted in the same transaction as the state change that
 * caused it. Parameters are computed at send time and never stored, so a result's content isn't
 * sitting in this table. The row ID goes out as biz_opaque_callback_data.
 */
export const outboxMessages = pgTable(
  "outbox_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    personId: uuid("person_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    kind: messageKind("kind").notNull(),
    state: outboxState("state").notNull().default("queued"),
    wamid: text("wamid").unique(),
    attempts: integer("attempts").notNull().default(0),
    errorCode: integer("error_code"),
    errorDetail: text("error_detail"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /**
     * When the person's own message opened a service window. While it is open, an invite goes as a free
     * interactive Flow message instead of the template.
     */
    windowOpenedAt: timestamp("window_opened_at", { withTimezone: true }),
  },
  (t) => [
    index("outbox_person_idx").on(t.personId),
    index("outbox_queued_idx").on(t.state, t.createdAt),
  ],
);

/**
 * Append-only delivery statuses, deliberately without a foreign key: a status can arrive before the
 * send response commits. The displayed state is derived by rank, so duplicates and reordering are
 * harmless.
 */
export const messageStatuses = pgTable(
  "message_statuses",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    wamid: text("wamid").notNull(),
    outboxId: uuid("outbox_id"),
    status: text("status").notNull(),
    errorCode: integer("error_code"),
    errorTitle: text("error_title"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("message_statuses_dedupe_idx").on(t.wamid, t.status),
    index("message_statuses_outbox_idx").on(t.outboxId),
  ],
);

/**
 * One row per thing that happened around the Flow, so a person's timeline survives a deploy. Append-only,
 * and a sweep deletes rows after 30 days. Only labels we control and numbers go here, never personal data:
 * no names, phones, tokens, observations, option labels or database error messages.
 */
export const flowTraces = pgTable(
  "flow_traces",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    /** When we finished handling it. A request began `total_ms` earlier. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    /** Null when we can't tell who it was: a refused request, an unknown token, or one of Meta's alerts. */
    personId: uuid("person_id").references(() => people.id, { onDelete: "cascade" }),
    kind: flowTraceKind("kind").notNull(),
    /** The Flow action, `nfm_reply`, or Meta's event name. */
    action: text("action"),
    /** The screen the request came from. */
    screen: text("screen"),
    /** The screen we answered with or the HTTP status, a client's error code, or an alert's state. */
    outcome: text("outcome"),
    /** From entering the route to having the encrypted response ready. */
    totalMs: integer("total_ms"),
    /** Waiting for the Event's row lock, which is part of `total_ms`. */
    lockMs: integer("lock_ms"),
    /** Writing what the request changed, through Postgres' COMMIT. Null when it changed nothing. */
    commitMs: integer("commit_ms"),
    /** Whether the client had already gone by the time the response was ready. */
    clientDisconnected: boolean("client_disconnected"),
    /** The numbers in one of Meta's alerts, under Meta's names. */
    metrics: jsonb("metrics"),
  },
  (t) => [
    index("flow_traces_person_idx").on(t.personId, t.occurredAt),
    index("flow_traces_occurred_idx").on(t.occurredAt),
  ],
);

/**
 * Who drew whom. SECRET: this table must never reach the UI, logs or serialized page data.
 * Only the code that sends a result or repairs the chain reads it.
 */
export const drawAssignments = pgTable(
  "draw_assignments",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    giverId: uuid("giver_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
    receiverId: uuid("receiver_id")
      .notNull()
      .references(() => people.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.giverId] })],
);

/**
 * Inbound messages already handled, so a webhook Meta redelivers can't add or answer twice. Only the
 * wamid: no body, no phone. A sweep deletes rows after 7 days.
 */
export const inboundMessages = pgTable(
  "inbound_messages",
  {
    wamid: text("wamid").primaryKey(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("inbound_messages_received_idx").on(t.receivedAt)],
);

/** Process-wide switches, such as the messaging pause after a global WhatsApp failure. */
export const systemFlags = pgTable("system_flags", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const adminSessions = pgTable("admin_sessions", {
  tokenHash: text("token_hash").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: createdAt(),
});

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);
