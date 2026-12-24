import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { MAX_PROJECTED_TREE_DEPTH, projectTreeForResponse } = await jiti.import("./project-tree.ts");

const msg = (id, role, content) => ({ type: "message", id, parentId: null, timestamp: "t", message: { role, content } });
const info = (id) => ({ type: "session_info", id, parentId: null, timestamp: "t", name: "x" });
const model = (id) => ({ type: "model_change", id, parentId: null, timestamp: "t", provider: "test", modelId: "test" });
const node = (entry, children = []) => ({ entry, children });

function findProjectedNode(nodes, id) {
  const pending = [...nodes];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current.entry.id === id) return current;
    pending.push(...current.children);
  }
  return undefined;
}

test("attaches the first branch message preview to the contracted representative", () => {
  const arm1Leaf = node(msg("a2", "assistant", "答一"));
  const arm1 = node(info("s1"), [node(msg("u2", "user", [
    { type: "text", text: "分支一的问题" },
    { type: "image", data: "base64-secret", mimeType: "image/png" },
  ]), [arm1Leaf])]);
  const arm2 = node(msg("u2b", "user", "分支二的问题"), [node(msg("a2b", "assistant", "答二"))]);
  const a1 = node(msg("a1", "assistant", "答"), [arm1, arm2]);
  const root = node(msg("u1", "user", "第一问"), [a1]);

  const [projectedRoot] = projectTreeForResponse([root]);
  const projectedA1 = projectedRoot.children[0];
  assert.equal(projectedA1.entry.id, "a1");
  assert.equal(projectedA1.children[0].entry.id, "a2");
  assert.deepEqual(projectedA1.children[0].compressedEntryIds, ["s1", "u2"]);
  assert.deepEqual(projectedA1.children[0].branchPreview, { role: "user", text: "分支一的问题" });
  assert.equal(projectedA1.children[1].entry.id, "a2b");
  assert.deepEqual(projectedA1.children[1].compressedEntryIds, ["u2b"]);
  assert.deepEqual(projectedA1.children[1].branchPreview, { role: "user", text: "分支二的问题" });
  assert.equal(JSON.stringify(projectedRoot).includes("base64-secret"), false);
});

test("does not copy thinking or tool payloads from a compressed assistant label source", () => {
  const assistant = node(msg("a1", "assistant", [
    { type: "thinking", thinking: "thinking-secret" },
    { type: "text", text: "可见回答" },
    { type: "toolCall", id: "tc1", name: "read", arguments: { value: "tool-secret" } },
  ]), [node(info("leaf1"))]);
  const sibling = node(msg("u2", "user", "另一个分支"), [node(info("leaf2"))]);
  const projected = projectTreeForResponse([node(info("root"), [assistant, sibling])]);
  const leaf = findProjectedNode(projected, "leaf1");

  assert.deepEqual(leaf.branchPreview, { role: "assistant", text: "可见回答" });
  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes("thinking-secret"), false);
  assert.equal(serialized.includes("tool-secret"), false);
});

test("carries previews through non-message roots in multi-root trees", () => {
  const root1 = node(model("m1"), [node(msg("u1", "user", "第一个问题"), [node(msg("a1", "assistant", "回答一"))])]);
  const root2 = node(info("s2"), [node(msg("u2", "user", "第二个问题"), [node(msg("a2", "assistant", "回答二"))])]);
  const projected = projectTreeForResponse([root1, root2]);

  assert.deepEqual(projected[0].children[0].branchPreview, { role: "user", text: "第一个问题" });
  assert.deepEqual(projected[1].children[0].branchPreview, { role: "user", text: "第二个问题" });
  assert.deepEqual(projected[0].children[0].compressedEntryIds, ["u1"]);
  assert.deepEqual(projected[1].children[0].compressedEntryIds, ["u2"]);
});

test("normalizes and bounds preview text and labels image-only messages", () => {
  const longText = `  第一行\n\n第二行 ${"x".repeat(80)}`;
  const textArm = node(msg("u1", "user", longText), [node(info("leaf1"))]);
  const imageArm = node(msg("u2", "user", [{ type: "image", data: "secret-image", mimeType: "image/png" }]), [node(info("leaf2"))]);
  const projected = projectTreeForResponse([node(info("root"), [textArm, imageArm])]);
  const textPreview = findProjectedNode(projected, "leaf1").branchPreview;
  const imagePreview = findProjectedNode(projected, "leaf2").branchPreview;

  assert.equal(textPreview.text.startsWith("第一行 第二行 "), true);
  assert.equal(textPreview.text.length, 41);
  assert.equal(textPreview.text.endsWith("…"), true);
  assert.deepEqual(imagePreview, { role: "user", text: "[image]" });
  assert.equal(JSON.stringify(projected).includes("secret-image"), false);
});

test("does not copy unknown message roles into previews", () => {
  const unknownRole = `unknown-role-${"x".repeat(80)}`;
  const arm = node(msg("m1", unknownRole, "可见内容"), [node(info("leaf1"))]);
  const sibling = node(msg("u2", "user", "另一个分支"), [node(info("leaf2"))]);
  const projected = projectTreeForResponse([node(info("root"), [arm, sibling])]);
  const preview = findProjectedNode(projected, "leaf1").branchPreview;

  assert.deepEqual(preview, { text: "可见内容" });
  assert.equal(JSON.stringify(projected).includes("unknown-role-"), false);
});

test("carries previews through the depth-limit flattening path", () => {
  let deepArm = node(info("prefix"), [node(msg("deep-user", "user", "深层问题"), [node(info("deep-leaf"))])]);
  for (let i = 0; i < MAX_PROJECTED_TREE_DEPTH + 2; i++) {
    deepArm = node(info(`branch-${i}`), [deepArm, node(info(`side-${i}`))]);
  }

  const projected = projectTreeForResponse([deepArm]);
  const leaf = findProjectedNode(projected, "deep-leaf");
  assert.deepEqual(leaf.branchPreview, { role: "user", text: "深层问题" });
  assert.deepEqual(leaf.compressedEntryIds, ["prefix", "deep-user"]);
  assert.equal(findProjectedNode(projected, "deep-user"), undefined);
});

test("a long chain below the depth limit keeps every id, each leaf its own", () => {
  // Copying the ids at every step made this chain cost the square of its length: seconds, on each read.
  const chain = (prefix, length, end) => {
    let current = end;
    for (let i = length - 1; i >= 0; i--) current = node(info(`${prefix}-${i}`), [current]);
    return current;
  };
  const ids = (prefix, length) => Array.from({ length }, (_, i) => `${prefix}-${i}`);
  const fork = node(info("fork"), [
    chain("left", 3, node(info("left-leaf"))),
    chain("right", 2, node(info("right-leaf"))),
  ]);
  let deepArm = chain("long", 20_000, fork);
  for (let i = 0; i < MAX_PROJECTED_TREE_DEPTH + 2; i++) {
    deepArm = node(info(`branch-${i}`), [deepArm, node(info(`side-${i}`))]);
  }

  const projected = projectTreeForResponse([deepArm]);
  assert.deepEqual(findProjectedNode(projected, "fork").compressedEntryIds, ids("long", 20_000));
  assert.deepEqual(findProjectedNode(projected, "left-leaf").compressedEntryIds, ids("left", 3));
  assert.deepEqual(findProjectedNode(projected, "right-leaf").compressedEntryIds, ids("right", 2));
  assert.equal(findProjectedNode(projected, "side-0").compressedEntryIds, undefined);
});

test("linear sessions still project to root + leaf only", () => {
  const root = node(msg("u1", "user", "第一问"), [node(msg("a1", "assistant", "答"))]);
  const [projected] = projectTreeForResponse([root]);
  assert.equal(projected.entry.id, "u1");
  assert.equal(projected.children.length, 1);
  assert.equal(projected.children[0].entry.id, "a1");
});

test("does not preview transcript system messages", () => {
  // Pi >= 0.86 stores the prompt as a system message at the root and before tool changes.
  const system = (id) => ({ type: "message", id, parentId: null, timestamp: "t", message: { role: "system", content: "", sections: { preamble: "You are an expert coding assistant." }, toolsAdded: [] } });
  const arm = node(system("s1"), [node(msg("u1", "user", "第一个分支"), [node(info("leaf1"))])]);
  const sibling = node(system("s2"), [node(msg("u2", "user", "另一个分支"), [node(info("leaf2"))])]);
  const projected = projectTreeForResponse([node(info("root"), [arm, sibling])]);

  assert.deepEqual(findProjectedNode(projected, "leaf1").branchPreview, { role: "user", text: "第一个分支" });
  assert.deepEqual(findProjectedNode(projected, "leaf2").branchPreview, { role: "user", text: "另一个分支" });
  assert.equal(JSON.stringify(projected).includes("expert coding assistant"), false);
});

test("full navigation trees omit provider signatures without changing SDK entries", () => {
  const content = [
    { type: "thinking", thinking: "", thinkingSignature: "encrypted-reasoning", redacted: true },
    { type: "text", text: "visible answer", textSignature: "message-id" },
  ];
  const root = node(msg("a1", "assistant", content), [node(msg("a2", "assistant", content))]);
  const original = JSON.stringify(root);
  const projected = projectTreeForResponse([root]);

  for (const id of ["a1", "a2"]) {
    assert.deepEqual(findProjectedNode(projected, id).entry.message.content, [
      { type: "thinking", thinking: "", redacted: true },
      { type: "text", text: "visible answer" },
    ]);
  }
  assert.equal(JSON.stringify(root), original);
});

test("a branch preview does not end in half an emoji", () => {
  const leaf = node(msg("a2", "assistant", "ok"));
  const arm1 = node(msg("u2", "user", `${"x".repeat(39)}\u{1F600} tail`), [leaf]);
  const arm2 = node(msg("u3", "user", "other"), [node(msg("a3", "assistant", "ok"))]);
  const root = node(msg("a1", "assistant", "q"), [arm1, arm2]);
  const [projected] = projectTreeForResponse([root]);
  assert.equal(projected.children[0].branchPreview.text, `${"x".repeat(39)}\u2026`);
});
