import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

const eslintConfig = [
  // demo/ is a separate Next.js project with its own lint config.
  { ignores: ["demo/**", ".claude/**"] },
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
];

export default eslintConfig;
