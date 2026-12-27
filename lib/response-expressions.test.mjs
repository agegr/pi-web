import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  checkExpression,
  checkName,
  evaluate,
  expressionGuide,
  parseState,
} from "./response-expressions.ts";

const ref = (name) => ({ ref: name });

test("parseState accepts undefined and validated scalar state", () => {
  assert.deepEqual(parseState(undefined), {});
  const state = {
    count: 3,
    ratio: -0.5,
    max: 1e12,
    min: -1e12,
    enabled: true,
    empty: "",
    label: "Quarter 1: North",
    emoji: "🙂 ok",
  };
  assert.deepEqual(parseState(state), state);
  assert.deepEqual(parseState(Object.assign(Object.create(null), { a: 1 })), { a: 1 });
  assert.deepEqual(parseState(Object.freeze({ a: "frozen" })), { a: "frozen" });
  assert.equal(parseState({ s: "x".repeat(256) }).s.length, 256);
});

test("parseState enforces key names, reserved names, and the key budget", () => {
  assert.equal(checkName("a"), "a");
  assert.equal(checkName("A_b9"), "A_b9");
  assert.equal(checkName(`a${"b".repeat(31)}`), `a${"b".repeat(31)}`);
  for (const bad of ["", "1a", "_a", "a-b", "a b", "é", `a${"b".repeat(32)}`, 42, null, undefined]) {
    assert.throws(() => checkName(bad), Error);
  }
  for (const reserved of [
    "constructor",
    "prototype",
    "__proto__",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
  ]) {
    assert.throws(() => checkName(reserved), Error);
    assert.throws(() => parseState({ [reserved]: 1 }), Error);
  }

  const keys24 = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`k${i}`, i]));
  assert.equal(Object.keys(parseState(keys24)).length, 24);
  const keys25 = { ...keys24, k24: 24 };
  assert.throws(() => parseState(keys25), Error);
});

test("parseState rejects invalid values and non-plain objects without side effects", () => {
  for (const bad of [
    { n: NaN },
    { n: Infinity },
    { n: -Infinity },
    { n: 1e12 + 1 },
    { n: -1e12 - 1 },
    { s: "x".repeat(257) },
    { s: "line\nbreak" },
    { s: "line\rbreak" },
    { s: "tab\there" },
    { s: "nul\u0000" },
    { s: "c1\u0085" },
    { s: "sep\u2028" },
    { s: "bidi\u202e" },
    { s: "lone\ud800" },
    { s: "lone\udc00" },
    { v: null },
    { v: undefined },
    { v: [1, 2] },
    { v: { nested: 1 } },
    { v: 1n },
    { v: Symbol("x") },
    { v: () => 1 },
  ]) {
    assert.throws(() => parseState(bad), Error);
  }
  for (const bad of [null, [], "state", 1, true, new Date(), () => ({})]) {
    assert.throws(() => parseState(bad), Error);
  }

  let touched = false;
  const getterState = {};
  Object.defineProperty(getterState, "x", {
    enumerable: true,
    get() {
      touched = true;
      return 1;
    },
  });
  assert.throws(() => parseState(getterState), Error);
  assert.equal(touched, false);

  const symbolic = { a: 1 };
  symbolic[Symbol("hidden")] = 2;
  assert.throws(() => parseState(symbolic), Error);

  const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
  assert.throws(() => parseState(polluted), Error);
  assert.equal(({}).polluted, undefined);
});

test("evaluates literals, references, and numeric operators", () => {
  assert.equal(evaluate(42, {}), 42);
  assert.equal(evaluate("hello", {}), "hello");
  assert.equal(evaluate(true, {}), true);
  assert.equal(evaluate(ref("x"), { x: 7 }), 7);
  assert.equal(evaluate(["add", 2, 3], {}), 5);
  assert.equal(evaluate(["sub", 2, 5], {}), -3);
  assert.equal(evaluate(["mul", 4, 1.5], {}), 6);
  assert.equal(evaluate(["div", 7, 2], {}), 3.5);
  assert.equal(evaluate(["min", 3, 1, 2], {}), 1);
  assert.equal(evaluate(["max", 3, 1, 2], {}), 3);
  assert.equal(evaluate(["sum", 1, 2, 3, 4], {}), 10);
  assert.equal(evaluate(["add", ["mul", ref("a"), 2], 1], { a: 4 }), 9);
});

test("evaluates comparisons, logic, conditionals, formatting, and text containment", () => {
  assert.equal(evaluate(["eq", 1, 1], {}), true);
  assert.equal(evaluate(["eq", "a", "b"], {}), false);
  assert.equal(evaluate(["eq", true, true], {}), true);
  assert.equal(evaluate(["lt", 1, 2], {}), true);
  assert.equal(evaluate(["lte", 2, 2], {}), true);
  assert.equal(evaluate(["gt", 3, 2], {}), true);
  assert.equal(evaluate(["gte", 2, 3], {}), false);
  assert.equal(evaluate(["and", true, false], {}), false);
  assert.equal(evaluate(["or", false, true], {}), true);
  assert.equal(evaluate(["not", false], {}), true);
  assert.equal(evaluate(["if", true, 1, 2], {}), 1);
  assert.equal(evaluate(["if", false, "a", "b"], {}), "b");
  assert.equal(evaluate(["if", false, true, false], {}), false);
  assert.equal(evaluate(["format", 1.23456, 2], {}), "1.23");
  assert.equal(evaluate(["format", 1.5, 0], {}), "2");
  assert.equal(evaluate(["format", 1.5, 6], {}), "1.500000");
  assert.equal(evaluate(["format", -2.25, 1], {}), "-2.3");
  assert.equal(evaluate(["contains", "Hello World", "world"], {}), true);
  assert.equal(evaluate(["contains", "Hello World", "planet"], {}), false);
  assert.equal(evaluate(["contains", "abc", ""], {}), true);
});

test("checkExpression returns static types and does not evaluate branches", () => {
  assert.equal(checkExpression(1, {}), "number");
  assert.equal(checkExpression("x", {}), "string");
  assert.equal(checkExpression(false, {}), "boolean");
  assert.equal(checkExpression(ref("n"), { n: 1 }), "number");
  assert.equal(checkExpression(["div", 1, 0], {}), "number");
  assert.equal(checkExpression(["format", ["div", 1, 0], 2], {}), "string");
  assert.equal(checkExpression(["if", true, 1, ["div", 1, 0]], {}), "number");
  assert.equal(checkExpression(["gt", ["div", 1, 0], 0], {}), "boolean");

  assert.throws(() => checkExpression(["if", true, 1, ref("missing")], {}), Error);
  assert.throws(() => checkExpression(["if", true, 1, "text"], {}), Error);
  assert.throws(() => checkExpression(["if", true, 1, ["sum", ...Array(64).fill(1)]], {}), Error);

  assert.equal(evaluate(["if", true, 1, ["div", 1, 0]], {}), 1);
  assert.equal(evaluate(["if", false, ["div", 1, 0], 2], {}), 2);
  assert.equal(evaluate(["and", false, ["gt", ["div", 1, 0], 0]], {}), false);
  assert.equal(evaluate(["or", true, ["gt", ["div", 1, 0], 0]], {}), true);
});

test("division by zero and out-of-range intermediates are runtime errors", () => {
  assert.throws(() => evaluate(["div", 1, 0], {}), Error);
  assert.throws(() => evaluate(["div", 1, ["sub", 2, 2]], {}), Error);
  assert.equal(checkExpression(["div", 1, 0], {}), "number");

  for (const expr of [
    ["mul", 1e12, 2],
    ["add", 1e12, 1],
    ["sub", -1e12, 1],
    ["div", 1e12, 1e-9],
    ["div", 1, 1e-13],
    ["sum", 1e12, 1e12, -1e12],
  ]) {
    assert.throws(() => evaluate(expr, {}), Error);
  }
  assert.equal(evaluate(["mul", 1e6, 1e6], {}), 1e12);
  assert.equal(evaluate(["sum", 999999999999, 1], {}), 1e12);
  assert.equal(checkExpression(["mul", 1e12, 2], {}), "number");
});

test("rejects malformed expressions, wrong arities, and type errors", () => {
  const state = { n: 1, s: "a", b: true, digits: 2 };
  for (const bad of [
    ["add", 1],
    ["add", 1, 2, 3],
    ["sub", 1],
    ["mul", 1, 2, 3],
    ["div", 1],
    ["min", 1],
    ["max", 1],
    ["min", 1, "2"],
    ["sum", 1, true],
    ["sum"],
    ["eq", 1],
    ["eq", 1, "1"],
    ["eq", "a", true],
    ["lt", "a", "b"],
    ["lt", 1, 2, 3],
    ["lte", 1, "2"],
    ["gt", true, 1],
    ["gte", 1],
    ["and", true],
    ["and", 1, true],
    ["and", true, true, true],
    ["or", false],
    ["or", "a", "b"],
    ["or", true, true, true],
    ["not"],
    ["not", 1],
    ["not", true, false],
    ["if", true, 1],
    ["if", true, 1, "x"],
    ["if", "yes", 1, 2],
    ["if", true, 1, 2, 3],
    ["format", "1", 2],
    ["format", 1, -1],
    ["format", 1, 7],
    ["format", 1, 1.5],
    ["format", 1, "2"],
    ["format", 1, ref("digits")],
    ["format", 1, ["add", 1, 1]],
    ["format", 1],
    ["format", 1, 2, 3],
    ["contains", 1, "a"],
    ["contains", "a", true],
    ["contains", "a"],
    ["pow", 2, 3],
    [],
    [123],
    undefined,
    null,
    {},
    { ref: 1 },
    { ref: "n", extra: true },
    { ref: "missing" },
    { ref: "constructor" },
    { ref: "__proto__" },
    { ref: "a-b" },
    NaN,
    Infinity,
    -Infinity,
    1e12 + 1,
    "x".repeat(513),
  ]) {
    assert.throws(() => evaluate(bad, state), Error);
    assert.throws(() => checkExpression(bad, state), Error);
  }
  assert.equal(evaluate({ ref: "digits" }, state), 2);
  assert.equal(evaluate("x".repeat(512), {}), "x".repeat(512));
  assert.equal(evaluate(["format", 1, 0], {}), "1");
});

test("enforces depth and node budgets across all branches", () => {
  let depth8 = true;
  for (let i = 0; i < 7; i++) depth8 = ["not", depth8];
  assert.equal(checkExpression(depth8, {}), "boolean");
  assert.equal(evaluate(depth8, {}), false);
  const depth9 = ["not", depth8];
  assert.throws(() => checkExpression(depth9, {}), Error);
  assert.throws(() => evaluate(depth9, {}), Error);

  const nodes64 = ["sum", ...Array(63).fill(1)];
  assert.equal(checkExpression(nodes64, {}), "number");
  assert.equal(evaluate(nodes64, {}), 63);
  const nodes65 = ["sum", ...Array(64).fill(1)];
  assert.throws(() => checkExpression(nodes65, {}), Error);
  assert.throws(() => evaluate(nodes65, {}), Error);

  const branchOverBudget = ["if", true, 1, nodes65];
  assert.throws(() => checkExpression(branchOverBudget, {}), Error);
});

test("rejects hostile containers, getters, cycles, and sparse arrays without side effects", () => {
  let touched = false;

  const getterArray = ["add", 1, 2];
  Object.defineProperty(getterArray, 1, {
    enumerable: true,
    get() {
      touched = true;
      return 1;
    },
  });
  assert.throws(() => evaluate(getterArray, {}), Error);
  assert.equal(touched, false);

  const getterRef = {};
  Object.defineProperty(getterRef, "ref", {
    enumerable: true,
    get() {
      touched = true;
      return "x";
    },
  });
  assert.throws(() => evaluate(getterRef, { x: 1 }), Error);
  assert.equal(touched, false);

  const extra = ["add", 1, 2];
  extra.extra = true;
  assert.throws(() => evaluate(extra, {}), Error);

  const sparse = ["add", 1, 2];
  delete sparse[1];
  assert.throws(() => evaluate(sparse, {}), Error);

  const huge = new Array(1000);
  huge[0] = "add";
  assert.throws(() => evaluate(huge, {}), Error);

  const cyclic = ["not"];
  cyclic.push(cyclic);
  assert.throws(() => evaluate(cyclic, {}), Error);

  const withSymbol = ["add", 1, 2];
  withSymbol[Symbol("x")] = 1;
  assert.throws(() => evaluate(withSymbol, {}), Error);

  const refSymbol = { ref: "x" };
  refSymbol[Symbol("x")] = 1;
  assert.throws(() => evaluate(refSymbol, { x: 1 }), Error);

  const frozenExpr = Object.freeze(["add", 1, 2]);
  const frozenState = Object.freeze({ a: 1 });
  assert.equal(evaluate(frozenExpr, frozenState), 3);
  assert.deepEqual(frozenState, { a: 1 });
  assert.deepEqual(frozenExpr, ["add", 1, 2]);

  assert.match(expressionGuide, /add\/sub\/mul\/div/);
  assert.match(expressionGuide, /if\(cond/);
  assert.ok(expressionGuide.length >= 350 && expressionGuide.length <= 500);

  const source = readFileSync(new URL("./response-expressions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\beval\s*\(/);
  assert.doesNotMatch(source, /\bnew\s+Function\b/);
});

test("works for a form discount example", () => {
  const state = parseState({
    price: 120,
    quantity: 3,
    discount: 0.15,
    member: true,
    code: "SAVE10",
  });
  const total = [
    "format",
    [
      "mul",
      ["mul", ref("price"), ref("quantity")],
      ["if", ref("member"), ["sub", 1, ref("discount")], 1],
    ],
    2,
  ];
  assert.equal(checkExpression(total, state), "string");
  assert.equal(evaluate(total, state), "306.00");

  const codeLabel = ["if", ["contains", ref("code"), "save"], "discount applied", "no discount"];
  assert.equal(checkExpression(codeLabel, state), "string");
  assert.equal(evaluate(codeLabel, state), "discount applied");
});
