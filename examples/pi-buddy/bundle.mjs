import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";

// Both the panel and the offline preview use the same self-contained module.
const result = await build({
  entryPoints: ["src/card.js"],
  bundle: true,
  loader: { ".css": "text" },
  write: false,
  format: "esm",
  minify: true,
  banner: { js: "/* eslint-disable -- Generated Three.js bundle. Edit src/ instead. */" },
  target: "safari16.2",
  legalComments: "eof",
});
const card = result.outputFiles[0];
if (card.contents.length > 2 * 1024 * 1024) throw new Error("Web Card exceeds 2 MiB");
await mkdir("dist", { recursive: true });
await writeFile("dist/buddy.mjs", card.contents);
await writeFile("dist/preview.html", `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pi Buddy</title>
<body style="margin:0"><main id="buddy"></main>
<script type="module">
import buddy from "data:text/javascript;base64,${Buffer.from(card.contents).toString("base64")}";
const el = document.getElementById("buddy");
try {
  buddy({el});
} catch (error) {
  el.textContent = "无法启动 3D 预览，请使用支持 WebGL 2 的浏览器。";
  throw error;
}
</script></body></html>`);
console.log(`Pi Buddy · ${Math.round(card.contents.length / 1024)} KiB · dist/preview.html`);
