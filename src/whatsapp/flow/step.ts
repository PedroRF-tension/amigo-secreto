import type { Stage } from "@/domain/stage";

/** Must match `max-chars` and `max-length` in flow.json. */
export const NAME_MAX_CHARS = 80;
export const OBSERVATION_MAX_CHARS = 300;

export interface FlowOption {
  id: string;
  label: string;
}

/** What the form needs to know about a person. Null means the token is unknown, as in builder preview. */
export interface FlowState {
  event: { name: string; organizerName: string; stage: Stage };
  person: {
    answerStatus: "none" | "participating" | "declined";
    override: "include" | "exclude" | null;
    openedAt: Date | null;
  };
  variations: FlowOption[];
  priceRanges: FlowOption[];
}

/** BACK isn't here: no screen sets `refresh_on_back`, so the client never sends it. */
export type FlowAction = "ping" | "INIT" | "data_exchange";

export interface FlowPayload {
  screen?: string;
  data?: Record<string, unknown>;
  flow_token?: string;
}

/** What should change in the database, applied by the caller in the transaction holding the Event lock. */
export type FlowCommit =
  | { type: "open" }
  | { type: "answer"; name: string; variationIds: string[]; priceRangeId: string | null; observation: string | null };

export type FlowResponse = { data: Record<string, unknown> } | { screen: string; data: Record<string, unknown> };

export interface FlowStepResult {
  response: FlowResponse;
  commit: FlowCommit | null;
}

interface Notice {
  title: string;
  message: string;
}

const UNAVAILABLE: Notice = {
  title: "Formulário indisponível",
  message: "Este formulário não está disponível. Use o botão da message que você recebeu.",
};

const START_OVER: Notice = {
  title: "As opções mudaram",
  message: "As opções deste amigo secreto mudaram enquanto você respondia. Abra o formulário de novo.",
};

/** Why this person can't answer right now, or null when they can. Never HTTP 427: see docs/adr/0003. */
function blockingNotice({ event, person }: FlowState): Notice | null {
  const { organizerName: organizer } = event;
  if (person.override === "exclude") {
    return {
      title: "Formulário indisponível",
      message: `Você não faz parte deste amigo secreto. Se parece um engano, fale com ${organizer}.`,
    };
  }
  if (person.answerStatus !== "none") {
    return {
      title: "Resposta já enviada",
      message: `Você já respondeu, e a primeira resposta é a que vale. Para mudar algo, fale com ${organizer}.`,
    };
  }
  switch (event.stage) {
    case "draft":
      return {
        title: "Formulário ainda fechado",
        message: "O formulário deste amigo secreto ainda não abriu.",
      };
    case "closed":
      return {
        title: "Respostas encerradas",
        message: "As respostas deste amigo secreto foram encerradas. Se o formulário reabrir, é só voltar aqui.",
      };
    case "drawn":
      return {
        title: "Sorteio realizado",
        message: "O sorteio deste amigo secreto já foi realizado.",
      };
    case "collecting":
      return null;
  }
}

const screen = (id: string, data: object): FlowResponse => ({ screen: id, data: { ...data } });

/** Closes the Flow, which is what makes WhatsApp send `nfm_reply`. */
const success = (flowToken: string | undefined) =>
  screen("SUCCESS", { extension_message_response: { params: { flow_token: flowToken } } });
const options = (list: FlowOption[]) => list.map(({ id, label }) => ({ id, title: label }));

type FormScreen = "NAME" | "VARIATIONS" | "PRICE_RANGE" | "OBSERVATION";

/** The screens this person sees. A Variation or Price Range step only exists when there's more than one to choose from. */
function formScreens({ variations, priceRanges }: FlowState): FormScreen[] {
  return [
    "NAME",
    ...(variations.length > 1 ? (["VARIATIONS"] as const) : []),
    ...(priceRanges.length > 1 ? (["PRICE_RANGE"] as const) : []),
    "OBSERVATION",
  ];
}

/** The Footer's progress cue. */
function progress(state: FlowState, screen: FormScreen): string {
  const screens = formScreens(state);
  return `Passo ${screens.indexOf(screen) + 1} de ${screens.length}`;
}

function nameScreen(state: FlowState, error?: string): FlowResponse {
  const { event } = state;
  return screen("NAME", {
    event_name: event.name,
    invitation: `${event.organizerName} convidou você para este amigo secreto.`,
    progress: progress(state, "NAME"),
    ...(error && { error_message: error }),
  });
}

function variationsScreen(state: FlowState, name: string, error?: string): FlowResponse {
  return screen("VARIATIONS", {
    name,
    variations: options(state.variations),
    single_variation: state.variations.length === 1,
    progress: progress(state, "VARIATIONS"),
    ...(error && { error_message: error }),
  });
}

function priceRangeScreen(state: FlowState, name: string, ticks: string[], error?: string): FlowResponse {
  return screen("PRICE_RANGE", {
    name,
    ticks,
    price_ranges: options(state.priceRanges),
    progress: progress(state, "PRICE_RANGE"),
    ...(error && { error_message: error }),
  });
}

/** Participation depends on the winner, so the review says what these ticks mean for this person. */
function ticksConsequence(ticked: number, total: number): string {
  if (total === 1) return "Esta é a única variação deste amigo secreto.";
  if (ticked === total) return "Você marcou todas, então a vencedora vai ser uma das suas.";
  return `Você marcou ${ticked} de ${total}. Se vencer outra, você fica de fora desta rodada.`;
}

/**
 * The last screen doubles as the review. What an admin or a person typed only ever reaches plain-text components,
 * so markdown characters in it stay literal without any escaping, which Meta doesn't document. The lint enforces this.
 */
function observationScreen(state: FlowState, name: string, ticks: string[], priceRange: string, error?: string): FlowResponse {
  const ticked = state.variations.filter(({ id }) => ticks.includes(id));
  return screen("OBSERVATION", {
    name,
    ticks,
    price_range: priceRange,
    ticked_labels: ticked.map(({ label }) => label).join(", "),
    ticks_consequence: ticksConsequence(ticked.length, state.variations.length),
    price_label: state.priceRanges.find(({ id }) => id === priceRange)?.label ?? "Sem faixa definida",
    progress: progress(state, "OBSERVATION"),
    ...(error && { error_message: error }),
  });
}

function readName(data: Record<string, unknown>): string | null {
  const name = typeof data.name === "string" ? data.name.trim() : "";
  return name && name.length <= NAME_MAX_CHARS ? name : null;
}

function readTicks(data: Record<string, unknown>): string[] {
  return Array.isArray(data.ticks) ? data.ticks.filter((id) => typeof id === "string") : [];
}

const known = (ids: string[], list: FlowOption[]) => ids.filter((id) => list.some((option) => option.id === id));

function stepVariations(state: FlowState, data: Record<string, unknown>): FlowStepResult {
  const name = readName(data);
  if (!name) return { response: screen("NOTICE", START_OVER), commit: null };

  const sent = readTicks(data);
  const ask = (error: string) => ({ response: variationsScreen(state, name, error), commit: null });
  if (sent.length === 0) return ask("Marque pelo menos uma variação.");
  const ticks = known(sent, state.variations);
  if (ticks.length !== sent.length) return ask("As opções mudaram. Confira e marque de novo.");
  return afterTicks(state, name, ticks);
}

/** Where the form goes once the ticks are known, whether the person made them or there was only one Variation. */
function afterTicks(state: FlowState, name: string, ticks: string[]): FlowStepResult {
  if (state.priceRanges.length > 1) return { response: priceRangeScreen(state, name, ticks), commit: null };
  // Recorded as their vote, so the Tally has one to count and the option can't be removed from under it.
  const onlyRange = state.priceRanges[0]?.id ?? "";
  return { response: observationScreen(state, name, ticks, onlyRange), commit: null };
}

/** With a single Variation there's nothing to choose: answering is accepting it, so its screen is skipped. */
function stepName(state: FlowState, data: Record<string, unknown>): FlowStepResult {
  const name = readName(data);
  if (!name) return { response: nameScreen(state, "Digite seu nome."), commit: null };
  const [only, ...others] = state.variations;
  if (only && others.length === 0) return afterTicks(state, name, [only.id]);
  return { response: variationsScreen(state, name), commit: null };
}

function stepPriceRange(state: FlowState, data: Record<string, unknown>): FlowStepResult {
  const name = readName(data);
  const ticks = known(readTicks(data), state.variations);
  if (!name || ticks.length === 0) return { response: screen("NOTICE", START_OVER), commit: null };

  const priceRange = typeof data.price_range === "string" ? data.price_range : "";
  if (known([priceRange], state.priceRanges).length === 0) {
    return { response: priceRangeScreen(state, name, ticks, "Escolha uma faixa de preço."), commit: null };
  }
  return { response: observationScreen(state, name, ticks, priceRange), commit: null };
}

/** The final step: this is where an Answer commits. */
function stepObservation(state: FlowState, data: Record<string, unknown>, flowToken: string | undefined): FlowStepResult {
  const name = readName(data);
  const ticks = known(readTicks(data), state.variations);
  const priceRange = typeof data.price_range === "string" ? data.price_range : "";
  const priceRangeId = known([priceRange], state.priceRanges)[0] ?? null;
  // Only an Event with no Price Ranges at all arrives here without one.
  const priceOk = priceRangeId !== null || state.priceRanges.length === 0;
  if (!name || ticks.length === 0 || !priceOk) return { response: screen("NOTICE", START_OVER), commit: null };

  const observation = typeof data.observation === "string" ? data.observation.trim() : "";
  if (observation.length > OBSERVATION_MAX_CHARS) {
    const error = `Use no máximo ${OBSERVATION_MAX_CHARS} caracteres.`;
    return { response: observationScreen(state, name, ticks, priceRange, error), commit: null };
  }
  return {
    response: success(flowToken),
    commit: { type: "answer", name, variationIds: ticks, priceRangeId, observation: observation || null },
  };
}

/**
 * Decides one Flow request. Pure: the caller loads `state` under the Event lock, sends `response` and
 * applies `commit`. State is rechecked on every action, because INIT may not refire when a form reopens.
 * Screens that can't route back (forward-only, see flow.json) ask the person to start over instead.
 */
export function flowStep(state: FlowState | null, action: FlowAction, payload: FlowPayload): FlowStepResult {
  if (action === "ping") return { response: { data: { status: "active" } }, commit: null };
  if (payload.data?.error) return { response: { data: { acknowledged: true } }, commit: null };

  const notice = state ? blockingNotice(state) : UNAVAILABLE;

  if (action === "INIT") {
    const commit: FlowCommit | null = state && !state.person.openedAt ? { type: "open" } : null;
    if (!state || notice) return { response: screen("ENTRY_NOTICE", notice ?? UNAVAILABLE), commit };
    return { response: nameScreen(state), commit };
  }

  // The Answer was saved but the phone never got our SUCCESS. Commits nothing, so the first Answer stands.
  const retriedFinalStep =
    payload.screen === "OBSERVATION" && state?.person.answerStatus === "participating" && state.person.override !== "exclude";
  if (retriedFinalStep) return { response: success(payload.flow_token), commit: null };

  if (!state || notice) return { response: screen("NOTICE", notice ?? UNAVAILABLE), commit: null };

  const data = payload.data ?? {};
  switch (payload.screen) {
    case "NAME":
      return stepName(state, data);
    case "VARIATIONS":
      return stepVariations(state, data);
    case "PRICE_RANGE":
      return stepPriceRange(state, data);
    case "OBSERVATION":
      return stepObservation(state, data, payload.flow_token);
    default:
      return { response: screen("NOTICE", START_OVER), commit: null };
  }
}
