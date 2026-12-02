import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true });
const {
  createSideChatToolPolicyExtension,
  SIDE_TOOL_POLICY_EXTENSION_NAME,
  sideToolBlockReason,
} = await jiti.import("./side-tool-policy.ts");
const { SIDE_TOOLS } = await jiti.import("./side-session.ts");

/** The tool_call handler the policy registers, off a stand-in pi. */
function policyHandler() {
  const extension = createSideChatToolPolicyExtension();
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
  const handler = policyHandler();
  for (const name of SIDE_TOOLS) assert.equal(handler({ toolName: name }), undefined);
  for (const name of ["edit", "write", "apply_patch", "subagents", "codemode", "ext_tool", "mcp__server__tool"]) {
    assert.deepEqual(handler({ toolName: name }), { block: true, reason: sideToolBlockReason(name) });
  }
  assert.match(sideToolBlockReason("edit"), /^"edit" was blocked: this side chat only runs .* \(ADR 0007\)/);
});
