// Static response extension declarations: the pure, browser-safe format and expansion
// helpers shared by the server reader, the API route and the page (no Node imports).

export type ResponseExtensionFieldType = "string" | "number" | "boolean";
export type ResponseExtensionFieldValue = string | number | boolean;

export type ResponseExtension = {
  type: string;
  version: 1;
  description: string;
  fields: Record<string, ResponseExtensionFieldType>;
  template: unknown;
  example: Record<string, ResponseExtensionFieldValue>;
};

/** The static node types a response template may use. */
export const RESPONSE_EXTENSION_NODE_TYPES = [
  "box",
  "row",
  "column",
  "grid",
  "card",
  "divider",
  "text",
  "heading",
  "metric",
  "progress",
  "comparison",
  "timeline",
] as const;

export const RESPONSE_EXTENSION_MAX_FIELDS = 8;
export const RESPONSE_EXTENSION_MAX_DEFINITIONS = 4;
export const RESPONSE_EXTENSION_MAX_DEPTH = 8;
export const RESPONSE_EXTENSION_MAX_NODES = 64;
export const RESPONSE_EXTENSION_MAX_STRING = 4096;

const MAX_DESCRIPTION_LENGTH = 500;
const MAX_OBJECT_KEYS = 64;
const MAX_ARRAY_ITEMS = 64;

const NODE_TYPES = new Set<string>(RESPONSE_EXTENSION_NODE_TYPES);
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const UNSAFE_TEXT_PATTERN = /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u;

// Keys that would describe an action, an expression or something remote, plus the
// usual prototype-pollution names. Templates are static data only.
const LOWER_DOM_EVENT_KEYS = new Set([
  "onclick",
  "onchange",
  "oninput",
  "onsubmit",
  "onload",
  "onerror",
  "onmessage",
  "onfocus",
  "onblur",
  "onkeydown",
  "onkeyup",
  "onkeypress",
  "onmousedown",
  "onmouseup",
  "onmouseover",
  "onmouseout",
  "onmousemove",
  "onpointerdown",
  "onpointerup",
  "onpointermove",
  "ontouchstart",
  "ontouchend",
  "ontouchmove",
  "ondrag",
  "ondrop",
  "onwheel",
  "onscroll",
  "onreset",
  "onselect",
  "ontoggle",
]);

const FORBIDDEN_KEYS = new Set([
  "action",
  "actions",
  "handler",
  "handlers",
  "callback",
  "callbacks",
  "expression",
  "expressions",
  "expr",
  "eval",
  "execute",
  "script",
  "scripts",
  "code",
  "href",
  "url",
  "uri",
  "src",
  "remote",
  "request",
  "fetch",
  "endpoint",
  "method",
  "import",
  "navigate",
  "navigation",
  "dangerouslySetInnerHTML",
  "innerHTML",
  "html",
  "on",
  "form",
  "submit",
  "constructor",
  "prototype",
  "__proto__",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(record);
  if (actual.length !== keys.length) return false;
  return keys.every((key) => Object.hasOwn(record, key));
}

function isSafeKey(key: string): boolean {
  if (!key || key.length > 64) return false;
  if (/^on[A-Z]/.test(key) || LOWER_DOM_EVENT_KEYS.has(key.toLowerCase())) return false;
  return !FORBIDDEN_KEYS.has(key);
}

function isSafeText(value: string, maxLength: number): boolean {
  return value.length <= maxLength && !UNSAFE_TEXT_PATTERN.test(value);
}

function isValidToolName(tool: unknown): tool is string {
  return typeof tool === "string" && TOOL_NAME_PATTERN.test(tool);
}

function isValidExtensionType(type: unknown, tool?: string): type is string {
  if (typeof type !== "string" || type.length > 200) return false;
  if (tool !== undefined) {
    if (!isValidToolName(tool)) return false;
    const prefix = `ext.${tool}.`;
    if (!type.startsWith(prefix)) return false;
    return SLUG_PATTERN.test(type.slice(prefix.length));
  }
  if (!type.startsWith("ext.")) return false;
  const body = type.slice(4);
  const dot = body.lastIndexOf(".");
  if (dot <= 0 || dot === body.length - 1) return false;
  return TOOL_NAME_PATTERN.test(body.slice(0, dot)) && SLUG_PATTERN.test(body.slice(dot + 1));
}

function isPlaceholderCandidate(value: Record<string, unknown>): boolean {
  return Object.hasOwn(value, "field");
}

function isExactPlaceholder(value: unknown): value is { field: string } {
  return isPlainRecord(value) && hasExactKeys(value, ["field"]) && typeof value.field === "string";
}

function isFieldName(name: string): boolean {
  return FIELD_NAME_PATTERN.test(name) && !FORBIDDEN_KEYS.has(name);
}

function isFieldValue(value: unknown, type: ResponseExtensionFieldType): value is ResponseExtensionFieldValue {
  if (type === "string") return typeof value === "string" && value.length <= RESPONSE_EXTENSION_MAX_STRING;
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === "boolean";
}

function validateFields(input: unknown): Record<string, ResponseExtensionFieldType> {
  if (!isPlainRecord(input)) throw new Error("fields must be an object");
  const keys = Object.keys(input);
  if (keys.length > RESPONSE_EXTENSION_MAX_FIELDS) throw new Error("fields has more than 8 entries");
  const fields: Record<string, ResponseExtensionFieldType> = {};
  for (const key of keys) {
    if (!isFieldName(key)) throw new Error(`invalid field name: ${key}`);
    const type = input[key];
    if (type !== "string" && type !== "number" && type !== "boolean") {
      throw new Error(`field ${key} has an invalid type`);
    }
    fields[key] = type;
  }
  return fields;
}

function validateExample(input: unknown, fields: Record<string, ResponseExtensionFieldType>): Record<string, ResponseExtensionFieldValue> {
  if (!isPlainRecord(input)) throw new Error("example must be an object");
  const fieldNames = Object.keys(fields);
  if (!hasExactKeys(input, fieldNames)) throw new Error("example must contain exactly the declared fields");
  const example: Record<string, ResponseExtensionFieldValue> = {};
  for (const name of fieldNames) {
    const type = fields[name];
    const value = input[name];
    if (!isFieldValue(value, type)) throw new Error(`example.${name} must be a ${type}`);
    example[name] = value;
  }
  return example;
}

function validatePropValues(
  input: unknown,
  fields: Record<string, ResponseExtensionFieldType>,
  label: string,
): Record<string, ResponseExtensionFieldValue> {
  if (!isPlainRecord(input)) throw new Error(`${label} must be an object`);
  const fieldNames = Object.keys(fields);
  if (!hasExactKeys(input, fieldNames)) throw new Error(`${label} must contain exactly the declared fields`);
  const values: Record<string, ResponseExtensionFieldValue> = {};
  for (const name of fieldNames) {
    const type = fields[name];
    const value = input[name];
    if (!isFieldValue(value, type)) throw new Error(`${label}.${name} must be a ${type}`);
    values[name] = value;
  }
  return values;
}

function validateStaticValue(
  input: unknown,
  fields: Record<string, ResponseExtensionFieldType>,
  depth: number,
): unknown {
  if (depth > RESPONSE_EXTENSION_MAX_DEPTH) throw new Error("template value is too deep");
  if (isPlainRecord(input) && isPlaceholderCandidate(input)) {
    if (!isExactPlaceholder(input)) throw new Error("a field placeholder must contain only a string field");
    if (!Object.hasOwn(fields, input.field)) throw new Error(`unknown field placeholder: ${input.field}`);
    return { field: input.field };
  }
  if (input === null || typeof input === "boolean") return input;
  if (typeof input === "string") {
    if (input.length > RESPONSE_EXTENSION_MAX_STRING) throw new Error("template string is too long");
    return input;
  }
  if (typeof input === "number") {
    if (!Number.isFinite(input)) throw new Error("template numbers must be finite");
    return input;
  }
  if (Array.isArray(input)) {
    if (input.length > MAX_ARRAY_ITEMS) throw new Error("template array is too large");
    return input.map((item) => validateStaticValue(item, fields, depth + 1));
  }
  if (isPlainRecord(input)) {
    if (Object.hasOwn(input, "type") && Object.hasOwn(input, "props")) {
      throw new Error("nodes are only allowed inside props.children");
    }
    const keys = Object.keys(input);
    if (keys.length > MAX_OBJECT_KEYS) throw new Error("template object is too large");
    const output: Record<string, unknown> = {};
    for (const key of keys) {
      if (!isSafeKey(key)) throw new Error(`unsafe template key: ${key}`);
      output[key] = validateStaticValue(input[key], fields, depth + 1);
    }
    return output;
  }
  throw new Error("template props must be static JSON values");
}

type NodeBudget = { nodes: number };

function validateNode(
  input: unknown,
  fields: Record<string, ResponseExtensionFieldType>,
  depth: number,
  budget: NodeBudget,
): unknown {
  if (depth > RESPONSE_EXTENSION_MAX_DEPTH) throw new Error("template node is too deep");
  if (!isPlainRecord(input) || !hasExactKeys(input, ["type", "props"])) {
    throw new Error("a template node must have exactly type and props");
  }
  const { type, props } = input;
  if (typeof type !== "string" || !NODE_TYPES.has(type)) throw new Error(`unsupported template node type: ${String(type)}`);
  budget.nodes += 1;
  if (budget.nodes > RESPONSE_EXTENSION_MAX_NODES) throw new Error("template has too many nodes");
  if (!isPlainRecord(props)) throw new Error("a template node's props must be an object");
  if (isExactPlaceholder(props)) throw new Error("a template node's props cannot be a field placeholder");
  const output: Record<string, unknown> = {};
  for (const key of Object.keys(props)) {
    if (!isSafeKey(key)) throw new Error(`unsafe template key: ${key}`);
    const value = props[key];
    if (key === "children") {
      if (!Array.isArray(value)) throw new Error("props.children must be an array of nodes");
      output.children = value.map((child) => validateNode(child, fields, depth + 1, budget));
      continue;
    }
    output[key] = validateStaticValue(value, fields, 0);
  }
  return { type, props: output };
}

function validateDefinition(input: unknown, tool?: string): ResponseExtension {
  if (!isPlainRecord(input)) throw new Error("a response extension must be an object");
  if (!hasExactKeys(input, ["type", "version", "description", "fields", "template", "example"])) {
    throw new Error("a response extension must have only type, version, description, fields, template and example");
  }
  if (!isValidExtensionType(input.type, tool)) throw new Error("type must be ext.<toolName>.<slug>");
  if (input.version !== 1) throw new Error("version must be 1");
  if (
    typeof input.description !== "string"
    || input.description.trim().length === 0
    || input.description.length > MAX_DESCRIPTION_LENGTH
    || !isSafeText(input.description, MAX_DESCRIPTION_LENGTH)
  ) {
    throw new Error("description must be a short single-line string");
  }
  const fields = validateFields(input.fields);
  const example = validateExample(input.example, fields);
  const budget: NodeBudget = { nodes: 0 };
  const template = validateNode(input.template, fields, 1, budget);
  return {
    type: input.type,
    version: 1,
    description: input.description,
    fields,
    template,
    example,
  };
}

/**
 * Parse one extension manifest: an array of 1–4 `ResponseExtension` definitions. Any
 * malformed entry, duplicate type, unknown field placeholder or budget overrun rejects the
 * whole manifest (an empty array). When `tool` is given, every type must belong to it.
 */
export function parseResponseExtensions(input: unknown, tool?: string): ResponseExtension[] {
  try {
    if (tool !== undefined && !isValidToolName(tool)) return [];
    if (!Array.isArray(input) || input.length === 0 || input.length > RESPONSE_EXTENSION_MAX_DEFINITIONS) return [];
    const extensions: ResponseExtension[] = [];
    const seen = new Set<string>();
    for (const entry of input) {
      const extension = validateDefinition(entry, tool);
      if (seen.has(extension.type)) return [];
      seen.add(extension.type);
      extensions.push(extension);
    }
    return extensions;
  } catch {
    return [];
  }
}

function expandStaticValue(input: unknown, values: Record<string, ResponseExtensionFieldValue>): unknown {
  if (isExactPlaceholder(input)) return values[input.field];
  if (Array.isArray(input)) return input.map((item) => expandStaticValue(item, values));
  if (isPlainRecord(input)) {
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(input)) output[key] = expandStaticValue(input[key], values);
    return output;
  }
  return input;
}

function expandNode(input: unknown, values: Record<string, ResponseExtensionFieldValue>): unknown {
  if (!isPlainRecord(input) || typeof input.type !== "string" || !isPlainRecord(input.props)) {
    throw new Error("invalid template node");
  }
  const output: Record<string, unknown> = {};
  const props = input.props;
  for (const key of Object.keys(props)) {
    if (key === "children") {
      if (!Array.isArray(props.children)) throw new Error("props.children must be an array");
      output.children = props.children.map((child) => expandNode(child, values));
      continue;
    }
    output[key] = expandStaticValue(props[key], values);
  }
  return { type: input.type, props: output };
}

/**
 * Validate a parsed definition and its props against the declared fields, then return a
 * copy of its template with every `{ field: "name" }` placeholder replaced by that scalar.
 * Throws an Error for a malformed definition, mismatched props or a template budget error.
 */
export function expandResponseExtension(definition: ResponseExtension, props: unknown): unknown {
  try {
    const parsed = validateDefinition(definition);
    const values = validatePropValues(props, parsed.fields, "props");
    return expandNode(parsed.template, values);
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  }
}
