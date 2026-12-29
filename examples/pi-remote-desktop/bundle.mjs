// The card runs in a frame that resolves no imports: web/ becomes one module.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const file = (path) => fileURLToPath(new URL(path, import.meta.url));

await build({
  entryPoints: [file("web/card.ts")],
  outfile: file("dist/desktop.mjs"),
  bundle: true,
  loader: { ".css": "text" },
  format: "esm",
  target: "safari16.2",
  minify: true,
  banner: { js: "/* eslint-disable -- Generated from web/. */" },
});
