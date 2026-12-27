export type Scalar = number | string | boolean;
export type Values = Record<string, Scalar>;

type ScalarType = "number" | "string" | "boolean";
type OpName =
  | "add"
  | "sub"
  | "mul"
  | "div"
  | "min"
  | "max"
  | "sum"
  | "eq"
  | "lt"
  | "lte"
  | "gt"
  | "gte"
  | "and"
  | "or"
  | "not"
  | "if"
  | "format"
  | "contains";

type Node =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "ref"; name: string }
  | { kind: "op"; op: OpName; args: Node[]; digits?: number };

interface Checked {
  node: Node;
  type: ScalarType;
}

const MAX_STATE_KEYS = 24;
const MAX_STATE_STRING = 256;
const MAX_LITERAL_STRING = 512;
const MAX_NUMBER = 1e12;
const MAX_DEPTH = 8;
const MAX_NODES = 64;
const NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

// Names that could reach a prototype member if used as a lookup key.
const RESERVED_NAMES = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "toString",
  "valueOf",
]);

function fail(message: string): never {
  throw new Error(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isPlainSingleLine(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return false;
      i++;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
    if (code === 0x2028 || code === 0x2029) return false;
    if (code >= 0x202a && code <= 0x202e) return false;
    if (code >= 0x2066 && code <= 0x2069) return false;
  }
  return true;
}

export function checkName(input: unknown): string {
  if (typeof input !== "string" || !NAME_PATTERN.test(input) || RESERVED_NAMES.has(input)) {
    fail("Invalid name");
  }
  return input;
}

export function parseState(input: unknown): Values {
  if (input === undefined) return {};
  if (!isPlainObject(input)) fail("Invalid state");
  if (Object.getOwnPropertySymbols(input).length > 0) fail("Invalid state");
  const names = Object.getOwnPropertyNames(input);
  if (names.length > MAX_STATE_KEYS) fail("Invalid state");

  const result: Values = {};
  for (const name of names) {
    checkName(name);
    const descriptor = Object.getOwnPropertyDescriptor(input, name);
    if (!descriptor || !("value" in descriptor)) fail("Invalid state");
    const value = descriptor.value;
    if (typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) > MAX_NUMBER) fail("Invalid state");
    } else if (typeof value === "string") {
      if (value.length > MAX_STATE_STRING || !isPlainSingleLine(value)) fail("Invalid state");
    } else if (typeof value !== "boolean") {
      fail("Invalid state");
    }
    Object.defineProperty(result, name, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

function readArrayItem(array: unknown[], index: number): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
  if (!descriptor || !("value" in descriptor)) fail("Invalid expression");
  return descriptor.value;
}

function isAllType(args: Checked[], type: ScalarType): boolean {
  return args.every((arg) => arg.type === type);
}

export function checkExpression(input: unknown, state: Readonly<Values>): "number" | "string" | "boolean" {
  return compile(input, parseState(state)).type;
}

function compile(input: unknown, state: Values): Checked {
  let nodes = 0;

  function makeNode(op: OpName, args: Checked[], type: ScalarType, digits?: number): Checked {
    return {
      node: { kind: "op", op, args: args.map((arg) => arg.node), digits },
      type,
    };
  }

  function visit(value: unknown, depth: number): Checked {
    if (depth > MAX_DEPTH) fail("Expression too complex");
    nodes++;
    if (nodes > MAX_NODES) fail("Expression too complex");

    if (typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) > MAX_NUMBER) fail("Invalid expression");
      return { node: { kind: "number", value }, type: "number" };
    }
    if (typeof value === "string") {
      if (value.length > MAX_LITERAL_STRING) fail("Invalid expression");
      return { node: { kind: "string", value }, type: "string" };
    }
    if (typeof value === "boolean") {
      return { node: { kind: "boolean", value }, type: "boolean" };
    }
    if (value === null || typeof value !== "object") fail("Invalid expression");

    if (Array.isArray(value)) {
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
      if (!lengthDescriptor || !("value" in lengthDescriptor) || typeof lengthDescriptor.value !== "number") {
        fail("Invalid expression");
      }
      const length = lengthDescriptor.value;
      if (!Number.isInteger(length) || length < 1 || length > MAX_NODES) fail("Invalid expression");
      if (Object.getOwnPropertySymbols(value).length > 0) fail("Invalid expression");
      if (Object.getOwnPropertyNames(value).length !== length + 1) fail("Invalid expression");

      const opValue = readArrayItem(value, 0);
      if (typeof opValue !== "string") fail("Invalid expression");

      const args: Checked[] = [];
      for (let i = 1; i < length; i++) {
        args.push(visit(readArrayItem(value, i), depth + 1));
      }

      switch (opValue) {
        case "add":
        case "sub":
        case "mul":
        case "div":
          if (args.length !== 2 || !isAllType(args, "number")) fail("Invalid expression");
          return makeNode(opValue, args, "number");
        case "min":
        case "max":
        case "sum":
          if (args.length < 2 || !isAllType(args, "number")) fail("Invalid expression");
          return makeNode(opValue, args, "number");
        case "eq":
          if (args.length !== 2 || args[0].type !== args[1].type) fail("Invalid expression");
          return makeNode("eq", args, "boolean");
        case "lt":
        case "lte":
        case "gt":
        case "gte":
          if (args.length !== 2 || !isAllType(args, "number")) fail("Invalid expression");
          return makeNode(opValue, args, "boolean");
        case "and":
        case "or":
          if (args.length !== 2 || !isAllType(args, "boolean")) fail("Invalid expression");
          return makeNode(opValue, args, "boolean");
        case "not":
          if (args.length !== 1 || args[0].type !== "boolean") fail("Invalid expression");
          return makeNode("not", args, "boolean");
        case "if": {
          if (args.length !== 3 || args[0].type !== "boolean" || args[1].type !== args[2].type) {
            fail("Invalid expression");
          }
          return makeNode("if", args, args[1].type);
        }
        case "format": {
          if (args.length !== 2 || args[0].type !== "number") fail("Invalid expression");
          const digitsNode = args[1].node;
          if (
            digitsNode.kind !== "number"
            || !Number.isInteger(digitsNode.value)
            || digitsNode.value < 0
            || digitsNode.value > 6
          ) {
            fail("Invalid expression");
          }
          return makeNode("format", args, "string", digitsNode.value);
        }
        case "contains":
          if (args.length !== 2 || !isAllType(args, "string")) fail("Invalid expression");
          return makeNode("contains", args, "boolean");
        default:
          fail("Invalid expression");
      }
    }

    if (!isPlainObject(value)) fail("Invalid expression");
    if (Object.getOwnPropertySymbols(value).length > 0) fail("Invalid expression");
    const names = Object.getOwnPropertyNames(value);
    if (names.length !== 1 || names[0] !== "ref") fail("Invalid expression");
    const refDescriptor = Object.getOwnPropertyDescriptor(value, "ref");
    if (!refDescriptor || !("value" in refDescriptor) || typeof refDescriptor.value !== "string") {
      fail("Invalid expression");
    }
    const name = checkName(refDescriptor.value);
    if (!Object.hasOwn(state, name)) fail("Unknown reference");
    const refValue = state[name];
    const refType: ScalarType = typeof refValue === "number" ? "number"
      : typeof refValue === "string" ? "string" : "boolean";
    return { node: { kind: "ref", name }, type: refType };
  }

  return visit(input, 1);
}

function checkedNumber(value: number): number {
  if (!Number.isFinite(value) || Math.abs(value) > MAX_NUMBER) fail("Number out of range");
  return value;
}

function runNumber(node: Node, state: Values): number {
  const value = run(node, state);
  if (typeof value !== "number") fail("Invalid expression");
  return value;
}

function runString(node: Node, state: Values): string {
  const value = run(node, state);
  if (typeof value !== "string") fail("Invalid expression");
  return value;
}

function runBoolean(node: Node, state: Values): boolean {
  const value = run(node, state);
  if (typeof value !== "boolean") fail("Invalid expression");
  return value;
}

function runOp(node: Extract<Node, { kind: "op" }>, state: Values): Scalar {
  const args = node.args;
  switch (node.op) {
    case "add":
      return checkedNumber(runNumber(args[0], state) + runNumber(args[1], state));
    case "sub":
      return checkedNumber(runNumber(args[0], state) - runNumber(args[1], state));
    case "mul":
      return checkedNumber(runNumber(args[0], state) * runNumber(args[1], state));
    case "div": {
      const left = runNumber(args[0], state);
      const right = runNumber(args[1], state);
      if (right === 0) fail("Division by zero");
      return checkedNumber(left / right);
    }
    case "min": {
      let result = runNumber(args[0], state);
      for (let i = 1; i < args.length; i++) {
        const value = runNumber(args[i], state);
        if (value < result) result = value;
      }
      return result;
    }
    case "max": {
      let result = runNumber(args[0], state);
      for (let i = 1; i < args.length; i++) {
        const value = runNumber(args[i], state);
        if (value > result) result = value;
      }
      return result;
    }
    case "sum": {
      let total = 0;
      for (const arg of args) total = checkedNumber(total + runNumber(arg, state));
      return total;
    }
    case "eq":
      return run(args[0], state) === run(args[1], state);
    case "lt":
      return runNumber(args[0], state) < runNumber(args[1], state);
    case "lte":
      return runNumber(args[0], state) <= runNumber(args[1], state);
    case "gt":
      return runNumber(args[0], state) > runNumber(args[1], state);
    case "gte":
      return runNumber(args[0], state) >= runNumber(args[1], state);
    case "and":
      if (!runBoolean(args[0], state)) return false;
      return runBoolean(args[1], state);
    case "or":
      if (runBoolean(args[0], state)) return true;
      return runBoolean(args[1], state);
    case "not":
      return !runBoolean(args[0], state);
    case "if":
      return runBoolean(args[0], state) ? run(args[1], state) : run(args[2], state);
    case "format": {
      const digits = node.digits;
      if (digits === undefined) fail("Invalid expression");
      return runNumber(args[0], state).toFixed(digits);
    }
    case "contains":
      return runString(args[0], state).toLowerCase().includes(runString(args[1], state).toLowerCase());
  }
}

function run(node: Node, state: Values): Scalar {
  switch (node.kind) {
    case "number":
    case "string":
    case "boolean":
      return node.value;
    case "ref":
      return state[node.name];
    case "op":
      return runOp(node, state);
  }
}

export function evaluate(input: unknown, state: Readonly<Values>): Scalar {
  const values = parseState(state);
  const checked = compile(input, values);
  return run(checked.node, values);
}

export const expressionGuide: string = [
  "Expressions: JSON number (finite, |n|<=1e12), string (<=512), boolean, {\"ref\":\"key\"} state lookup, or prefix array [op,...args].",
  "Ops: add/sub/mul/div, lt/lte/gt/gte (2 numbers); min/max/sum (2+ numbers); eq (2 same-type); and/or (2 booleans); not; if(cond,then,else, branches same type); format(number, digits 0-6 literal); contains(text, substring) case-insensitive.",
  "Depth<=8, <=64 nodes; |n|<=1e12; division by zero errors.",
].join(" ");
