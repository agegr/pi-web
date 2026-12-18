import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

/** `x.slice(0, n)` (or `substring` / `substr`): a cut of the start of a text by UTF-16 units. */
function isUnitCut(node) {
  return node?.type === "CallExpression"
    && node.callee.type === "MemberExpression"
    && !node.callee.computed
    && ["slice", "substring", "substr"].includes(node.callee.property.name)
    && node.arguments.length === 2
    && node.arguments[0].type === "Literal"
    && node.arguments[0].value === 0;
}

const startsWithEllipsis = (text) => typeof text === "string" && text.startsWith("\u2026");

// A text cut by UTF-16 units and given an ellipsis is display text, and a cut
// through an emoji shows its lone half as U+FFFD (#1980): cut it with
// lib/text-cut.ts, which never splits a surrogate pair.
const noUnitCutEllipsis = {
  meta: {
    type: "problem",
    messages: {
      unitCut: "A cut by UTF-16 units can split an emoji: use shortenText() or sliceText() from lib/text-cut.ts.",
    },
    schema: [],
  },
  create(context) {
    return {
      TemplateLiteral(node) {
        node.expressions.forEach((expression, index) => {
          if (isUnitCut(expression) && startsWithEllipsis(node.quasis[index + 1]?.value.cooked)) {
            context.report({ node: expression, messageId: "unitCut" });
          }
        });
      },
      BinaryExpression(node) {
        if (node.operator !== "+" || !isUnitCut(node.left)) return;
        const right = node.right.type === "Literal" ? node.right.value
          : node.right.type === "TemplateLiteral" ? node.right.quasis[0].value.cooked : undefined;
        if (startsWithEllipsis(right)) context.report({ node: node.left, messageId: "unitCut" });
      },
    };
  },
};

const eslintConfig = [
  // demo/ is a separate Next.js project with its own lint config.
  // site/scene/dist/ is the home page scene's generated bundle.
  { ignores: ["demo/**", ".claude/**", "site/scene/dist/**"] },
  ...coreWebVitals,
  ...typescript,
  {
    rules: {
      "react-hooks/immutability": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/refs": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    // A promise returned inside try / catch / finally settles after the block has
    // run its finally or left its catch: `return await` keeps it inside (#1914).
    files: ["**/*.ts", "**/*.tsx"],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { "@typescript-eslint/return-await": ["error", "in-try-catch"] },
  },
  {
    // `/` renders on the client, and Safari before 16.4 cannot parse a RegExp
    // lookbehind: one in any chunk is a blank page on iOS 16.2. SWC cannot
    // downlevel it. Emulate a leading one (lib/markdown.ts replaceNotPrecededBy()).
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      "no-restricted-syntax": ["error",
        { selector: "Literal[regex.pattern=/\\(\\?<[=!]/]", message: "No RegExp lookbehind: Safari < 16.4 cannot parse it (see replaceNotPrecededBy() in lib/markdown.ts)." },
        { selector: "NewExpression[callee.name='RegExp'] > Literal.arguments:first-child[value=/\\(\\?<[=!]/]", message: "No RegExp lookbehind: Safari < 16.4 cannot parse it (see replaceNotPrecededBy() in lib/markdown.ts)." },
      ],
    },
  },
  {
    files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "hooks/**/*.{ts,tsx}", "lib/**/*.{ts,tsx}"],
    plugins: { "pi-web": { rules: { "no-unit-cut-ellipsis": noUnitCutEllipsis } } },
    rules: { "pi-web/no-unit-cut-ellipsis": "error" },
  },
];

export default eslintConfig;
