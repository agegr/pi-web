import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { imageSrc, inlineImageData } = await jiti.import("./image-content.ts");

test("an image reads the same in pi's inline shape and in the source shape pi-web builds", () => {
  const inline = { type: "image", data: "AAAA", mimeType: "image/png" };
  const base64Source = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
  assert.deepEqual(inlineImageData(inline), { data: "AAAA", mimeType: "image/png" });
  assert.deepEqual(inlineImageData(base64Source), { data: "AAAA", mimeType: "image/png" });
  assert.equal(imageSrc(inline), "data:image/png;base64,AAAA");
  assert.equal(imageSrc(base64Source), "data:image/png;base64,AAAA");
});

test("a deferred image shows from its URL and has no inline data", () => {
  const deferred = { type: "image", source: { type: "url", media_type: "image/png", url: "/api/sessions/s/entries/e/tool-result-image?blockIndex=0" } };
  assert.equal(imageSrc(deferred), "/api/sessions/s/entries/e/tool-result-image?blockIndex=0");
  assert.equal(inlineImageData(deferred), null);
});

test("an image missing its data or type shows nothing", () => {
  assert.equal(imageSrc({ type: "image", source: { type: "base64", data: "AAAA" } }), "");
  assert.equal(inlineImageData({ type: "image", data: "AAAA" }), null);
});
