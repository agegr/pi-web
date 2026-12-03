import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  createSideChatToolPolicyExtension,
  SIDE_TOOL_POLICY_EXTENSION_NAME,
  sideToolBlockReason,
} = await jiti.import("./side-tool-policy.ts");

/** The tool_call handler the policy registers, off a stand-in pi. */
function policyHandler(runnable) {
  const extension = createSideChatToolPolicyExtension(runnable);
  assert.equal(extension.name, SIDE_TOOL_POLICY_EXTENSION_NAME);
  assert.equal(extension.hidden, true);
  let handler;
  extension.factory({ on: (type, fn) => {
    assert.equal(type, "tool_call");
    handler = fn;
  } });
  return handler;
}

test("lets the side chat's own tools through, and blocks everything else", () => {
  const runnable = ["read", "bash"];
  const handler = policyHandler(runnable);
  for (const name of runnable) assert.equal(handler({ toolName: name }), undefined);
  for (const name of ["grep", "powershell", "edit", "write", "apply_patch", "Agent", "codemode", "ext_tool", "mcp__server__tool"]) {
    assert.deepEqual(handler({ toolName: name }), { block: true, reason: sideToolBlockReason(name, runnable) });
  }
  assert.equal(sideToolBlockReason("edit", runnable), '"edit" was blocked: this side chat only runs read, bash (ADR 0007).');
});

test("a Read-only parent's side chat blocks the shell its recorded loadout still names", () => {
  const handler = policyHandler(["read", "grep", "find", "ls"]);
  assert.equal(handler({ toolName: "bash" }).block, true);
  assert.equal(handler({ toolName: "read" }), undefined);
  assert.match(sideToolBlockReason("read", []), /runs no tools/);
});
