# Response expressions

`lib/response-expressions.ts` is the shared, deterministic expression layer for rich responses. It uses only JSON-compatible values and plain JavaScript, with no dependencies, `eval`, `Function`, dynamic property lookup or side effects. The same checks and evaluation run in the browser and on the server.

## API

```ts
type Scalar = number | string | boolean;
type Values = Record<string, Scalar>;

parseState(input: unknown): Values
checkName(input: unknown): string
checkExpression(input: unknown, state: Readonly<Values>): "number" | "string" | "boolean"
evaluate(input: unknown, state: Readonly<Values>): Scalar
expressionGuide: string
```

- `parseState` validates untrusted state. `undefined` becomes `{}`; any other value must be a plain object with at most 24 own string-keyed data properties, no symbol keys and no accessors.
- `checkName` validates a state key and returns it.
- `checkExpression` validates the whole expression tree, including every branch, reference, type and budget, without evaluating it. Division by zero is not a static error.
- `evaluate` performs the same validation, then evaluates the expression and returns a scalar. Invalid input and runtime errors throw a short `Error`.
- `expressionGuide` is a compact English syntax hint intended for inclusion in a model prompt.

## State values

Keys must match `/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/` and must not be prototype-related names such as `constructor`, `prototype`, `__proto__`, `toString`, `valueOf` or `hasOwnProperty`.

Values are one of:

- A finite number with `|n| <= 1e12`.
- A plain single-line string of at most 256 UTF-16 code units. Control characters, unpaired surrogates, line separators and bidi controls are rejected.
- A boolean.

`parseState` reads property descriptors rather than invoking getters and pins the result on a fresh object.

## Expression grammar

Every expression node is one of:

- A scalar literal: finite number `|n| <= 1e12`, string of at most 512 code units, or boolean.
- A state reference: an exact plain object `{ "ref": "stateKey" }`. Extra properties, symbol keys and accessors are rejected.
- A prefix operation: an array `[op, ...args]` with no extra or sparse entries.

Depth starts at 1 and may not exceed 8. Every literal, reference and operation array counts as one node; the total may not exceed 64. Validation visits every branch and charges the shared budget before evaluation.

### Operators

| Operator | Arguments | Result | Notes |
| --- | --- | --- | --- |
| `add`, `sub`, `mul`, `div` | 2 numbers | number | `div` by zero throws at evaluation |
| `min`, `max`, `sum` | 2 or more numbers | number | `sum` also checks each intermediate total |
| `eq` | 2 values of the same scalar type | boolean | Strict equality |
| `lt`, `lte`, `gt`, `gte` | 2 numbers | boolean | Numeric comparisons |
| `and`, `or` | 2 booleans | boolean | Short-circuit evaluation |
| `not` | 1 boolean | boolean | Logical negation |
| `if` | condition boolean, then, else | matching branch type | Only the selected branch is evaluated |
| `format` | number, integer literal 0–6 | string | Fixed decimal digits via `toFixed` |
| `contains` | 2 strings | boolean | Case-insensitive substring test on the first argument |

Numeric arithmetic must remain finite and within `|n| <= 1e12` at every intermediate result. If `if`, `and` or `or` skips a branch, that branch is still validated statically, but its runtime errors are not triggered.

## Example

```json
{
  "state": {
    "price": 120,
    "quantity": 3,
    "discount": 0.15,
    "member": true,
    "code": "SAVE10"
  },
  "expression": [
    "format",
    [
      "mul",
      ["mul", { "ref": "price" }, { "ref": "quantity" }],
      ["if", { "ref": "member" }, ["sub", 1, { "ref": "discount" }], 1]
    ],
    2
  ]
}
```

`checkExpression` returns `"string"` and `evaluate` returns `"306.00"`.

## Failure behavior

Invalid state, names, shapes, arities, references, types, budgets and out-of-range literals throw `Invalid state`, `Invalid name`, `Invalid expression`, `Unknown reference` or `Expression too complex`. Runtime failures throw `Division by zero`, `Number out of range` or `Invalid expression`. Messages never include untrusted input.
