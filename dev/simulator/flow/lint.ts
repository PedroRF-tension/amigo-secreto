/**
 * What Meta would refuse, checked here because nothing can be published until issue #8. Limits come from
 * Meta's Flow JSON, components and error-codes references. Where Meta's text is ambiguous the check is the
 * stricter reading, such as declared data always present. Branches are counted per screen: Meta's draft
 * validation accepted 12 across the whole model on 2026-11-30.
 */

export interface DataDeclaration {
  type?: string;
  items?: DataDeclaration;
  properties?: Record<string, DataDeclaration>;
  __example__?: unknown;
}

export type FlowComponent = { type: string } & Record<string, unknown>;

export interface FlowScreen {
  id: string;
  title?: string;
  terminal?: boolean;
  success?: boolean;
  refresh_on_back?: boolean;
  data?: Record<string, DataDeclaration>;
  layout: { type: string; children: FlowComponent[] };
}

export interface FlowJson {
  version: string;
  data_api_version?: string;
  routing_model: Record<string, string[]>;
  screens: FlowScreen[];
}

const PUBLISHABLE_VERSIONS = ["5.1", "6.0", "6.1", "6.2", "6.3", "7.0", "7.1", "7.2", "7.3"];
const DATA_API_VERSIONS = ["3.0", "4.0"];
const MAX_BRANCHES = 10;
const MAX_OPTIONS = 20;
const OPTION_LIMITS: Record<string, number> = { title: 30, description: 300, metadata: 20 };
const MAX_FLOW_BYTES = 10 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 300 * 1024;
const MAX_IMAGES_PER_SCREEN = 3;
const MAX_IF_DEPTH = 3;
const SCALE_TYPES = ["cover", "contain"];
const FONT_WEIGHTS = ["bold", "italic", "bold_italic", "normal"];
const LABEL_VARIANTS = ["large"];
const CAN_HAVE_MARKDOWN = new Set(["TextBody", "TextCaption"]);
/** The only conditions the simulator evaluates. Anything richer needs teaching it first, so a walk stays real. */
const SIMPLE_CONDITION = /^(!?)\$\{data\.(\w+)\}$/;

/** Character limits per property. A component not listed here is refused, so adding one means adding its limits. */
const LIMITS: Record<string, Record<string, number>> = {
  TextHeading: { text: 80 },
  TextSubheading: { text: 80 },
  TextBody: { text: 4096 },
  TextCaption: { text: 409 },
  TextInput: { label: 20, "helper-text": 80, "error-message": 30 },
  TextArea: { label: 20, "helper-text": 80 },
  CheckboxGroup: { label: 30, description: 300 },
  RadioButtonsGroup: { label: 30, description: 300 },
  Footer: { label: 35, "left-caption": 15, "center-caption": 15, "right-caption": 15 },
  Image: {},
  If: {},
};
const NOT_BLANK = new Set(["TextHeading", "TextSubheading", "TextBody", "TextCaption"]);

function nullPaths(value: unknown, path: string): string[] {
  if (value === null) return [`${path} is null, which Flows don't support`];
  if (Array.isArray(value)) return value.flatMap((v, i) => nullPaths(v, `${path}[${i}]`));
  if (typeof value === "object" && value) {
    return Object.entries(value).flatMap(([k, v]) => nullPaths(v, `${path}.${k}`));
  }
  return [];
}

const branchesOf = (component: FlowComponent) => [
  ...((component.then as FlowComponent[] | undefined) ?? []),
  ...((component.else as FlowComponent[] | undefined) ?? []),
];

/** Every component on a screen, including all of an `If`'s branches. */
function everyComponent(children: FlowComponent[]): FlowComponent[] {
  return children.flatMap((c) => (c.type === "If" ? [c, ...everyComponent(branchesOf(c))] : [c]));
}

/** What a screen shows for this data: each `If` gives way to the branch its condition picks. */
export function visibleComponents(children: FlowComponent[], data: Record<string, unknown>): FlowComponent[] {
  return children.flatMap((component) => {
    if (component.type !== "If") return [component];
    const [, negated, name] = SIMPLE_CONDITION.exec(String(component.condition)) ?? [];
    const holds = negated ? !data[name] : Boolean(data[name]);
    return visibleComponents(((holds ? component.then : component.else) as FlowComponent[] | undefined) ?? [], data);
  });
}

/** A `${data.x}` property reads from `data`; anything else is the literal value. */
function resolve(value: unknown, data: Record<string, unknown>): unknown {
  if (typeof value !== "string") return value;
  const match = /^\$\{data\.(\w+)\}$/.exec(value);
  return match ? data[match[1]] : value;
}

/** Applied to examples by the lint and to real data by validateResponse, so both obey the same limits. */
function componentProblems(component: FlowComponent, where: string, data: Record<string, unknown>): string[] {
  const limits = LIMITS[component.type];
  if (!limits) return [`${where}: the simulator doesn't know component ${component.type}`];

  const problems: string[] = [];
  for (const [property, limit] of Object.entries(limits)) {
    const value = resolve(component[property], data);
    if (typeof value === "string" && value.length > limit) {
      problems.push(`${where}: ${component.type} ${property} has ${value.length} characters, over the limit of ${limit}`);
    }
  }
  if (NOT_BLANK.has(component.type)) {
    const text = resolve(component.text, data);
    if (typeof text === "string" && text.trim() === "") problems.push(`${where}: ${component.type} text is blank`);
  }

  if (component.type === "Image") problems.push(...imageProblems(component, where, data));

  if (component.type === "CheckboxGroup" || component.type === "RadioButtonsGroup") {
    const options = resolve(component["data-source"], data);
    if (Array.isArray(options)) {
      if (options.length < 1) problems.push(`${where}: ${component.type} needs at least 1 option`);
      if (options.length > MAX_OPTIONS) {
        problems.push(`${where}: ${component.type} has ${options.length} options, over the limit of ${MAX_OPTIONS} options`);
      }
      for (const option of options as Record<string, unknown>[]) {
        for (const [property, limit] of Object.entries(OPTION_LIMITS)) {
          const value = option[property];
          if (typeof value === "string" && value.length > limit) {
            problems.push(`${where}: option ${property} has ${value.length} characters, over the limit of ${limit}`);
          }
        }
      }
    }
  }
  return problems;
}

function imageProblems(image: FlowComponent, where: string, data: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const src = resolve(image.src, data);
  if (typeof src === "string") {
    const bytes = Buffer.from(src, "base64");
    const isJpeg = bytes.subarray(0, 3).toString("hex") === "ffd8ff";
    const isPng = bytes.subarray(0, 4).toString("hex") === "89504e47";
    if (!isJpeg && !isPng) problems.push(`${where}: Image src isn't a base64 JPEG or PNG`);
    if (bytes.length > MAX_IMAGE_BYTES) {
      problems.push(`${where}: Image has ${Math.ceil(bytes.length / 1024)} KB, over Meta's recommended 300 KB`);
    }
  }
  if (!image["alt-text"]) problems.push(`${where}: Image needs alt-text, for screen readers`);
  if (image["scale-type"] !== undefined && !SCALE_TYPES.includes(String(image["scale-type"]))) {
    problems.push(`${where}: Image scale-type ${image["scale-type"]} doesn't exist`);
  }
  return problems;
}

function ifProblems(component: FlowComponent, where: string, depth = 1): string[] {
  const problems: string[] = [];
  if (depth > MAX_IF_DEPTH) problems.push(`${where}: an If is nested ${depth} levels deep, over the limit of ${MAX_IF_DEPTH}`);
  if (!SIMPLE_CONDITION.test(String(component.condition))) {
    problems.push(`${where}: the simulator can't evaluate the If condition ${component.condition}`);
  }
  const { then, else: otherwise } = component as { then?: FlowComponent[]; else?: FlowComponent[] };
  if (!then?.length) problems.push(`${where}: an If needs at least one component in then`);
  if (otherwise && otherwise.length === 0) problems.push(`${where}: an If's else can't be empty`);
  for (const inner of branchesOf(component)) {
    if (inner.type === "Footer") problems.push(`${where}: a Footer inside an If, which the simulator's walk doesn't follow`);
    if (inner.type === "If") problems.push(...ifProblems(inner, where, depth + 1));
  }
  return problems;
}

/** Rules about how a component is written, which don't depend on the data it's given. */
function staticProblems(component: FlowComponent, where: string): string[] {
  const problems: string[] = [];
  const { type, text, markdown } = component;
  if (markdown !== undefined && !CAN_HAVE_MARKDOWN.has(type)) problems.push(`${where}: ${type} can't have markdown`);
  // Meta documents no way to escape markdown, so text someone typed could fake emphasis or a link.
  if (markdown === true && String(text).includes("${")) {
    problems.push(`${where}: ${type} has markdown on a dynamic value, and what someone typed must stay plain text`);
  }
  const weight = component["font-weight"];
  if (weight !== undefined && !FONT_WEIGHTS.includes(String(weight))) problems.push(`${where}: font-weight ${weight} doesn't exist`);
  const variant = component["label-variant"];
  if (variant !== undefined && !LABEL_VARIANTS.includes(String(variant))) problems.push(`${where}: label-variant ${variant} doesn't exist`);
  if (type === "Footer") {
    const [left, center, right] = [component["left-caption"], component["center-caption"], component["right-caption"]];
    if (center !== undefined && (left !== undefined || right !== undefined)) {
      problems.push(`${where}: center-caption can't sit next to left-caption or right-caption`);
    }
    if ((left === undefined) !== (right === undefined) && center === undefined) {
      problems.push(`${where}: left-caption and right-caption only work together`);
    }
  }
  return problems;
}

function typeProblems(value: unknown, declaration: DataDeclaration, path: string): string[] {
  const actual = Array.isArray(value) ? "array" : typeof value;
  if (declaration.type && actual !== declaration.type) return [`${path} should be ${declaration.type}, not ${actual}`];
  if (Array.isArray(value) && declaration.items) {
    return value.flatMap((item, i) => typeProblems(item, declaration.items!, `${path}[${i}]`));
  }
  if (actual === "object" && declaration.properties) {
    const object = value as Record<string, unknown>;
    return Object.entries(declaration.properties).flatMap(([key, inner]) =>
      key in object ? typeProblems(object[key], inner, `${path}.${key}`) : [],
    );
  }
  return [];
}

function entryScreens(flow: FlowJson): string[] {
  const inbound = new Set(Object.values(flow.routing_model).flat());
  return flow.screens.map((s) => s.id).filter((id) => !inbound.has(id));
}

function routingProblems(flow: FlowJson): string[] {
  const problems: string[] = [];
  const ids = new Set(flow.screens.map((s) => s.id));
  const model = flow.routing_model ?? {};

  for (const id of ids) {
    if (!(id in model)) problems.push(`${id} is missing from the routing model`);
  }
  for (const [from, targets] of Object.entries(model)) {
    if (!ids.has(from)) problems.push(`the routing model names ${from}, which isn't a screen`);
    for (const to of targets) {
      if (to === from) problems.push(`route ${from} -> ${to} goes to itself`);
      else if (!ids.has(to)) problems.push(`route ${from} -> ${to} goes to a screen that doesn't exist`);
    }
  }

  for (const [from, targets] of Object.entries(model)) {
    if (targets.length > MAX_BRANCHES) {
      problems.push(`${from} has ${targets.length} routing branches, over the limit of ${MAX_BRANCHES}`);
    }
  }

  if (entryScreens(flow).length === 0) problems.push("no entry screen: every screen has an inbound edge");

  // Forward-only: any path that returns to a screen is a loop, which includes a pair of opposite edges.
  const visit = (id: string, path: string[]) => {
    if (path.includes(id)) {
      problems.push(`routes aren't forward-only, loop: ${[...path, id].join(" -> ")}`);
      return;
    }
    for (const to of model[id] ?? []) if (to !== id) visit(to, [...path, id]);
  };
  for (const id of ids) visit(id, []);

  // Meta refuses a screen with no edges at all, entry screens included, so connection ignores direction.
  const [first] = ids;
  const seen = new Set<string>(first ? [first] : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [from, targets] of Object.entries(model)) {
      for (const to of targets) {
        if (seen.has(from) !== seen.has(to)) {
          seen.add(from);
          seen.add(to);
          grew = true;
        }
      }
    }
  }
  for (const id of ids) if (!seen.has(id)) problems.push(`${id} isn't connected to the rest of the screens`);

  for (const screen of flow.screens) {
    if ((model[screen.id] ?? []).length === 0 && !screen.terminal) {
      problems.push(`${screen.id} is a dead end but isn't terminal`);
    }
  }
  const terminals = flow.screens.filter((s) => s.terminal);
  if (!terminals.some((s) => s.success !== false)) problems.push("at least one terminal screen needs success true");
  return problems;
}

function screenProblems(screen: FlowScreen): string[] {
  const { id, data = {}, layout } = screen;
  const problems: string[] = [];

  if (id === "SUCCESS") problems.push("SUCCESS is a reserved screen id");
  if (!/^[A-Za-z_]+$/.test(id)) problems.push(`${id}: a screen id can only have letters and underscores`);
  if (screen.refresh_on_back) problems.push(`${id}: refresh_on_back, but the endpoint has no BACK handler`);
  if (screen.success !== undefined && !screen.terminal) problems.push(`${id}: success only applies to a terminal screen`);

  for (const [name, declaration] of Object.entries(data)) {
    if (!("__example__" in declaration)) problems.push(`${id}: data.${name} needs an __example__`);
    else problems.push(...typeProblems(declaration.__example__, declaration, `${id}: example of data.${name}`));
  }

  const examples = Object.fromEntries(Object.entries(data).map(([name, d]) => [name, d.__example__]));
  const children = layout?.children ?? [];
  const every = everyComponent(children);
  problems.push(...every.flatMap((c) => [...componentProblems(c, id, examples), ...staticProblems(c, id)]));
  problems.push(...children.filter((c) => c.type === "If").flatMap((c) => ifProblems(c, id)));

  const images = every.filter((c) => c.type === "Image").length;
  if (images > MAX_IMAGES_PER_SCREEN) problems.push(`${id}: ${images} Images, over the limit of ${MAX_IMAGES_PER_SCREEN} per screen`);

  // Across an If's branches too, which Meta also refuses.
  const names = every.map((c) => c.name).filter(Boolean);
  for (const name of new Set(names)) {
    if (names.indexOf(name) !== names.lastIndexOf(name)) problems.push(`${id}: form field ${name} can only appear once`);
  }

  const footers = children.filter((c) => c.type === "Footer");
  if (footers.length !== 1) problems.push(`${id}: a screen needs exactly one Footer, found ${footers.length}`);
  for (const footer of footers) {
    const action = footer["on-click-action"] as { name?: string } | undefined;
    if (action?.name === "navigate") problems.push(`${id}: navigate skips the recheck at the endpoint, use data_exchange`);
    if (action?.name === "complete" && !screen.terminal) problems.push(`${id}: complete on a screen that isn't terminal`);
  }

  const fields = new Set(every.map((c) => c.name));
  for (const [, source, name] of JSON.stringify(children).matchAll(/\$\{(data|form)\.(\w+)\}/g)) {
    if (source === "data" && !(name in data)) problems.push(`${id}: \${data.${name}} isn't declared in the screen's data`);
    if (source === "form" && !fields.has(name)) problems.push(`${id}: \${form.${name}} isn't a field on this screen`);
  }
  return problems;
}

/** Everything wrong with a Flow JSON, or an empty list. */
export function lintFlow(flow: FlowJson): string[] {
  const problems = nullPaths(flow, "flow");
  if (Buffer.byteLength(JSON.stringify(flow)) > MAX_FLOW_BYTES) problems.push("flow.json is over the limit of 10 MB");
  if (!PUBLISHABLE_VERSIONS.includes(flow.version)) problems.push(`version ${flow.version} can't be published`);
  if (!DATA_API_VERSIONS.includes(flow.data_api_version ?? "")) {
    problems.push(`data_api_version ${flow.data_api_version} isn't supported`);
  }
  return [...problems, ...routingProblems(flow), ...flow.screens.flatMap(screenProblems)];
}

export type RequestContext =
  | { action: "ping" }
  | { action: "error" }
  | { action: "INIT" }
  | { action: "data_exchange"; from: string };

/** Everything the WhatsApp client would reject in a response, or an empty list. */
export function validateResponse(flow: FlowJson, context: RequestContext, response: unknown): string[] {
  const { screen: target, data = {} } = (response ?? {}) as { screen?: string; data?: Record<string, unknown> };

  if (context.action === "ping") {
    return data.status === "active" ? [] : ["ping must answer data.status active"];
  }
  if (context.action === "error") {
    return data.acknowledged === true ? [] : ["an error notification must answer data.acknowledged true"];
  }

  const problems = nullPaths(response, "response");
  if (Buffer.byteLength(JSON.stringify(response)) > MAX_RESPONSE_BYTES) problems.push("the response is over Meta's 1 MB payload limit");
  const from = context.action === "data_exchange" ? flow.screens.find((s) => s.id === context.from) : undefined;

  if (target === "SUCCESS") {
    if (!from?.terminal) problems.push(`SUCCESS must come from a terminal screen, not ${from?.id ?? context.action}`);
    const params = (data.extension_message_response as { params?: { flow_token?: unknown } } | undefined)?.params;
    if (typeof params?.flow_token !== "string") problems.push("SUCCESS needs extension_message_response.params.flow_token");
    return problems;
  }

  const screen = flow.screens.find((s) => s.id === target);
  if (!screen) return [...problems, `response goes to unknown screen ${target}`];

  if (context.action === "INIT") {
    if (!entryScreens(flow).includes(screen.id)) problems.push(`INIT must land on an entry screen, and ${screen.id} has an inbound edge`);
  } else if (screen.id !== context.from && !flow.routing_model[context.from]?.includes(screen.id)) {
    problems.push(`${context.from} -> ${screen.id} isn't in the routing model`);
  }

  const declared = screen.data ?? {};
  for (const name of Object.keys(declared)) {
    if (!(name in data)) problems.push(`${screen.id}: data.${name} is missing`);
    else if (data[name] !== null) problems.push(...typeProblems(data[name], declared[name], `${screen.id}: data.${name}`));
  }
  for (const name of Object.keys(data)) {
    if (name !== "error_message" && !(name in declared)) problems.push(`${screen.id}: data.${name} isn't declared`);
  }
  return [...problems, ...visibleComponents(screen.layout.children, data).flatMap((c) => componentProblems(c, screen.id, data))];
}
