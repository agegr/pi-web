// The card runs in a frame that resolves no imports: web/ becomes one module.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const file = (path) => fileURLToPath(new URL(path, import.meta.url));

const target = "safari16.2";

// What runs on the browser's audio thread is a script of its own: the card has it as a text.
const { outputFiles: [speaker] } = await build({ entryPoints: [file("web/speaker.ts")], write: false, bundle: true, format: "iife", target, minify: true });

await build({
  entryPoints: [file("web/card.ts")],
  outfile: file("dist/desktop.mjs"),
  bundle: true,
  loader: { ".css": "text" },
  define: { SPEAKER: JSON.stringify(speaker.text) },
  format: "esm",
  target,
  minify: true,
  banner: { js: "/* eslint-disable -- Generated from web/. */" },
});
