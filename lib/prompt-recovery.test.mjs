import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { userMessageKey } = await createJiti(import.meta.url).import("./prompt-recovery.ts");

function textMessage(content) {
  return { role: "user", content, timestamp: 1 };
}

test("builds stable keys for matching optimistic text messages", () => {
  assert.equal(userMessageKey(textMessage("repeat this")), userMessageKey(textMessage("repeat this")));
  assert.notEqual(userMessageKey(textMessage("first")), userMessageKey(textMessage("second")));
});

test("includes attached images' type and size in optimistic message keys", () => {
  const submitted = {
    role: "user",
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AQID" } },
    ],
    timestamp: 1,
  };
  const differentImage = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "BAUGBw==" } },
    ],
  };
  const differentType = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AQID" } },
    ],
  };
  // A history read defers the upload to a URL and keeps its size (#2143).
  const deferred = {
    ...submitted,
    content: [
      { type: "text", text: "inspect" },
      { type: "image", source: { type: "url", media_type: "image/png", url: "/api/sessions/s/entries/e/user-image?blockIndex=1", uploadBytes: 3 } },
    ],
  };
  assert.notEqual(userMessageKey(submitted), userMessageKey(differentImage));
  assert.notEqual(userMessageKey(submitted), userMessageKey(differentType));
  assert.equal(userMessageKey(submitted), userMessageKey(deferred));
  assert.equal(userMessageKey(submitted), userMessageKey({ ...submitted, content: [submitted.content[0], { type: "image", data: "AQID", mimeType: "image/png" }] }));
});
