import type { InlineExtension } from "@earendil-works/pi-coding-agent";

// ADR 0007 (revised): a side chat's request names the parent's full tool list,
// so its prompt prefix matches the parent's and the parent's prompt cache is
// reused. The side chat itself runs only the parent's read-mostly tools; this
// policy enforces that at call time. Blocking instead of unregistering is
// what keeps the prefix identical: an allow-list would make pi record a tool
// delta, which providers that fold updates into the head would turn into a
// different prefix from token one.

export const SIDE_TOOL_POLICY_EXTENSION_NAME = "pi-web-side-tool-policy";

export function sideToolBlockReason(toolName: string, runnable: readonly string[]): string {
  const runs = runnable.length > 0 ? `only runs ${runnable.join(", ")}` : "runs no tools";
  return `"${toolName}" was blocked: this side chat ${runs} (ADR 0007).`;
}

/**
 * The policy of a side chat's session. It blocks every call to a tool outside
 * `runnable` (`sideExecutableToolNames()`: the parent's tools, its pin first,
 * cut down to `SIDE_TOOLS`), whatever tools its request named, and lets the
 * rest through unchanged. The list is exact, not `SIDE_TOOLS`: the request
 * names the parent's recorded loadout, which behind a Read-only pin still
 * holds `bash`. Nested calls (a tool calling another) reach `tool_call` too.
 */
export function createSideChatToolPolicyExtension(runnable: readonly string[]): InlineExtension {
  return {
    name: SIDE_TOOL_POLICY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("tool_call", (event) => {
        if (runnable.includes(event.toolName)) return undefined;
        return { block: true, reason: sideToolBlockReason(event.toolName, runnable) };
      });
    },
  };
}
