import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";

// The build's preview mode id is public in every release. Nothing that carries
// it may get past proxy.ts (bin/next-server.js); the Host check stands in for
// the password here. Production only: `next dev` makes its own id.
export async function checkPublishedPreviewId({ root, port }) {
  const { previewModeId } = JSON.parse(readFileSync(join(root, ".next/server/preview-props.json"), "utf8"));
  assert.ok(previewModeId, "the build has a preview mode id");
  const status = (headers) => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port, path: "/api/sessions", headers }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });

  const host = "untrusted.example";
  assert.equal(await status({}), 200);
  assert.equal(await status({ host }), 403);
  // Every reader of the id in next/dist/server.
  assert.equal(await status({ host, "x-prerender-revalidate": previewModeId }), 403, "on-demand revalidation");
  assert.equal(await status({ host, cookie: `__prerender_bypass=${previewModeId}` }), 403, "draft mode");
  assert.equal(await status({
    host, "x-next-revalidated-tags": "a", "x-next-revalidate-tag-token": previewModeId,
  }), 403, "revalidated tags");
}
