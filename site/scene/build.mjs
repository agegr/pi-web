import { build } from "esbuild";

// One self-contained module the home page imports as ./scene.mjs.
await build({
  entryPoints: ["src/scene.js"],
  bundle: true,
  format: "esm",
  minify: true,
  target: "safari16.2",
  legalComments: "eof",
  outfile: "dist/scene.mjs",
});
