import { checkExpression, checkName, evaluate, parseState, type Scalar, type Values } from "./response-expressions";
import { expandResponseExtension, parseResponseExtensions, type ResponseExtension } from "./response-extension";
import { builtInRegistry, createRegistry, RESPONSE_LIMITS as limits, type Field, type Registry, type Definition } from "./response-registry";

type Obj = Record<string, unknown>;
export type ResponseAction = { type: "reset" } | { type: "set"; key: string; value: Scalar }
  | { type: "copy" | "ask" | "insert"; text: string } | { type: "link"; url: string };
export type ResponseNode = {
  id: string; type: string; renderer: Definition["renderer"]; props: Obj; children: ResponseNode[];
  visible: boolean; action?: ResponseAction; value?: Scalar;
};
export type ResponseTree = { root: ResponseNode; initial: Values; state: Values; derived: Values };
export type ResponseChange = { type: "change"; id: string; value: Scalar } | { type: "click"; id: string };

function requireValue(test: unknown, detail: string): asserts test {
  if (!test) throw new Error(detail);
}
function object(value: unknown): Obj {
  requireValue(value && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype, "Expected a JSON object");
  return value as Obj;
}
function only(source: Obj, fields: string[]) {
  for (const key of Object.keys(source)) requireValue(fields.includes(key), "Unexpected field " + key.slice(0, 40));
}
function list(input: unknown, min: number, max: number) {
  requireValue(Array.isArray(input) && input.length >= min && input.length <= max, `Expected ${min}–${max} entries`);
  return input as unknown[];
}
function label(value: unknown, max = 100): string {
  requireValue(typeof value === "string" && value.length <= max && value.trim().length > 0
    && !/[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(value), `Expected plain text, 1–${max} units`);
  return value;
}
function distinct(names: string[]) {
  requireValue(new Set(names.map(s => s.trim())).size === names.length, "Duplicate names");
  return names;
}
function number(value: unknown): number {
  requireValue(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 1e12, "Expected a finite number within ±10¹²");
  return value;
}

// URLs are displayed before any user-initiated navigation or image load. The
// server never fetches them. Do not treat hostname checks as a DNS sandbox.
export function responseUrl(value: unknown) {
  const raw = label(value, 1024);
  requireValue(/^https:\/\//i.test(raw) && !/[\s\\]/.test(raw), "Expected HTTPS");
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, "");
  requireValue(!url.username && !url.password && !url.port && /\.[a-z][a-z0-9-]+$/i.test(host)
    && !/\.(local|localhost|internal|lan|home|invalid|test)$/i.test(host), "Expected a public HTTPS host without credentials");
  return url.href;
}

function action(input: unknown, state: Values, scope: Values): ResponseAction {
  const item = object(input);
  const type = item.type;
  if (type === "reset") { only(item, ["type"]); return { type }; }
  if (type === "set") {
    only(item, ["type", "key", "value"]);
    const key = checkName(item.key);
    requireValue(Object.hasOwn(state, key) && checkExpression(item.value, scope) === typeof state[key], "Invalid set target or type");
    return { type, key, value: evaluate(item.value, scope) };
  }
  if (type === "link") {
    only(item, ["type", "url"]);
    return { type, url: responseUrl(item.url) };
  }
  only(item, ["type", "text"]);
  requireValue(type === "copy" || type === "insert" || type === "ask", "Unknown action");
  const text = label(item.text, 512);
  // In pi a leading ! executes a command. No command, skill, attachment or
  // session mention may be submitted by a generated action.
  if (type !== "copy") requireValue(!/^[!/]|[@#]/.test(text.trim()), "Only ordinary text may enter chat");
  return { type, text };
}

function field(rule: Field, input: unknown, scope: Values): unknown {
  if (typeof rule !== "string") {
    requireValue(rule.some(v => input === v), "Expected " + rule.join(" | "));
    return input;
  }
  switch (rule) {
    case "text": return label(input, 512);
    case "title": return label(input);
    case "url": return responseUrl(input);
    case "bind": return checkName(input);
    case "labels": return distinct(list(input, 2, limits.labels).map(item => label(item, 48)));
    case "options": return distinct(list(input, 2, limits.options).map(item => label(item, 48)));
    case "number":
    case "scalar": {
      if (typeof input === "number") return number(input);
      if (rule === "scalar" && typeof input === "string") return label(input, 256);
      const kind = checkExpression(input, scope);
      requireValue(kind === "number" || (rule === "scalar" && kind === "string"), "Expected numeric expression or metric text");
      const result = evaluate(input, scope);
      if (typeof result === "string") return result === "" ? "" : label(result, 512);
      return number(result);
    }
    case "images": return list(input, 2, 8).map(item => {
      const row = object(item);
      only(row, ["src", "alt"]);
      return { src: responseUrl(row.src), alt: label(row.alt) };
    });
    case "plans":
    case "events": return list(input, rule === "plans" ? 2 : 1, rule === "plans" ? 6 : 12).map(item => {
      const row = object(item);
      only(row, rule === "plans" ? ["title", "detail"] : ["date", "title", "detail"]);
      return { title: label(row.title), ...(rule === "events" && { date: label(row.date, 48) }),
        ...(rule === "plans" || row.detail !== undefined ? { detail: label(row.detail, 384) } : {}) };
    });
    default: throw new Error("Invalid field rule");
  }
}

function checkBinding(type: string, value: Scalar, props: Obj) {
  if (props.options) {
    const options = props.options as string[];
    requireValue(typeof value === "string" && options.includes(value), "Selection outside options");
  } else if (type === "slider" || type === "number") {
    const min = number(props.min), max = number(props.max), step = number(props.step);
    const n = number(value);
    const ticks = (n - min) / step;
    requireValue(min < max && step > 0 && step <= max - min && n >= min && n <= max && Number.isFinite(ticks)
      && Math.abs(ticks - Math.round(ticks)) <= 1e-7, "Number outside range or step");
  } else requireValue(typeof value === (type === "input" ? "string" : "boolean"), "Wrong state type");
}

export function parseResponse(code: string, registry: Registry = builtInRegistry, current?: Values): ResponseTree {
  requireValue(code.length <= limits.bytes, "Payload exceeds 8192 UTF-16 units");
  const source = object(JSON.parse(code));
  requireValue(source.version === 1, "Unsupported response version");
  const initial = parseState(source.state);
  const state = current ? parseState(current) : initial;
  requireValue(Object.keys(initial).length === Object.keys(state).length && Object.keys(initial).every(key =>
    Object.hasOwn(state, key) && typeof state[key] === typeof initial[key]), "Invalid state update");
  const scope = { ...state };
  const derived: Values = {};
  if (source.derived !== undefined) {
    const entries = Object.entries(object(source.derived));
    requireValue(entries.length <= limits.derived && entries.length + Object.keys(state).length <= limits.state, "Too many derived values");
    for (const [key, expr] of entries) {
      checkName(key);
      requireValue(!Object.hasOwn(scope, key), "Duplicate state key");
      checkExpression(expr, scope);
      scope[key] = derived[key] = evaluate(expr, scope);
    }
  }
  let count = 0;
  const ids = new Set<string>();
  function visit(raw: unknown, path: string, depth: number, extension = false): ResponseNode {
    requireValue(++count <= limits.nodes && depth <= limits.depth, "Component tree budget exceeded");
    const obj = object(raw);
    const keys = ["id", "type", "props", "when"];
    if (depth === 1) keys.push("version", "state", "derived");
    only(obj, keys);
    const id = obj.id === undefined ? path : checkName(obj.id);
    requireValue(!ids.has(id), "Duplicate component id");
    ids.add(id);
    const def = typeof obj.type === "string" && registry.get(obj.type);
    requireValue(def && (!extension || !def.extension), "Unknown component");
    const { type, renderer } = def;
    const input = object(obj.props);
    const node: ResponseNode = { type, renderer, id, props: {}, children: [], visible: true };
    if (obj.when !== undefined) {
      requireValue(checkExpression(obj.when, scope) === "boolean", "Expected boolean condition");
      node.visible = evaluate(obj.when, scope) === true;
    }
    if (def.extension) {
      node.children = [visit(expandResponseExtension(def.extension, input), path + ".0", depth + 1, true)];
      return node;
    }
    only(input, Object.keys(def.fields).map(k => k.replace(/\?$/, "")));
    const props = node.props;
    for (const [name, rule] of Object.entries(def.fields)) {
      const key = name.replace(/\?$/, "");
      const data = input[key];
      if (data === undefined && name.endsWith("?")) continue;
      try {
        if (rule === "children") {
          node.children = list(data, 1, limits.children).map((child, i) => visit(child, path + "." + i, depth + 1, extension));
        } else if (rule === "action") node.action = action(data, state, scope);
        else if (rule === "series") {
          const series = list(data, 1, limits.series).map(item => {
            const row = object(item);
            only(row, ["name", "values"]);
            const size = (props.labels as string[]).length;
            return { name: label(row.name, 32), values: list(row.values, size, size).map(v => field("number", v, scope)) };
          });
          distinct(series.map(s => s.name));
          props.series = series;
        } else {
          if (rule === "number" && (key !== "value" || extension)) number(data);
          if (extension && rule === "scalar") requireValue(typeof data === "number" || typeof data === "string", "Static values only");
          props[key] = field(rule, data, scope);
        }
      } catch (error) {
        throw new Error(`${type}.${key}: ${error instanceof Error ? error.message : "Invalid data"}`);
      }
    }
    if (type === "progress") requireValue(number(props.max) > 0 && number(props.value) >= 0 && number(props.value) <= number(props.max), "Invalid progress");
    if (type === "tabs") requireValue(node.children.length === (props.options as string[]).length, "One child per tab required");
    if (typeof props.bind === "string") {
      requireValue(Object.hasOwn(state, props.bind), "Control requires a declared state key");
      node.value = state[props.bind];
      checkBinding(type, node.value, props);
    }
    return node;
  }
  return { root: visit(source, "$", 1), initial, state, derived };
}

// No handlers or targets arrive from the DOM. Resolve them against the active
// branch of the last validated tree. Revalidate the whole bounded transaction
// before committing, including each other control bound to the same key.
function findActive(node: ResponseNode, id: string): ResponseNode | undefined {
  if (!node.visible) return;
  if (node.id === id) return node;
  if (node.type === "expand" && !node.value) return;
  if (node.type === "tabs") return findActive(node.children[(node.props.options as string[]).indexOf(String(node.value))], id);
  for (const child of node.children) {
    const found = findActive(child, id);
    if (found) return found;
  }
}
export function dispatchResponse(tree: ResponseTree, event: ResponseChange, code: string, registry: Registry = builtInRegistry) {
  const node = findActive(tree.root, event.id);
  requireValue(node, "Inactive target");
  let next: Values;
  if (event.type === "change") {
    only(object(event), ["type", "id", "value"]);
    requireValue(typeof node.props.bind === "string", "Not a control");
    checkBinding(node.type, event.value, node.props);
    next = { ...tree.state, [node.props.bind]: event.value };
  } else {
    only(object(event), ["type", "id"]);
    requireValue(event.type === "click" && node.action, "Not a button");
    const a = node.action;
    if (a.type === "reset") next = tree.initial;
    else if (a.type === "set") next = { ...tree.state, [a.key]: a.value };
    else return { tree, client: a };
  }
  return { tree: parseResponse(code, registry, next), client: undefined, reset: next === tree.initial };
}

export function responseRegistry(input: readonly ResponseExtension[] = []): Registry {
  if (!input.length) return builtInRegistry;
  const candidates = parseResponseExtensions(input).filter(def => JSON.stringify([def.type, def.fields, def.description, def.example]).length <= 512);
  const registry = createRegistry(candidates);
  for (const [type, def] of registry) {
    if (!def.extension) continue;
    try { parseResponse(JSON.stringify({ version: 1, type, props: def.example }), registry); }
    catch { registry.delete(type); }
  }
  return registry;
}
