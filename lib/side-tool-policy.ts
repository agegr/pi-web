import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { SIDE_TOOLS } from "./side-session";

// ADR 0007 (revised): a side chat's request names the parent's full tool list,
// so its prompt prefix matches the parent's and the parent's prompt cache is
// reused. The side chat itself runs only the parent's read-mostly tools; this
// policy enforces that at call time. Blocking instead of unregistering is
// what keeps the prefix identical: an allow-list would make pi record a tool
// delta, which providers that fold updates into the head would turn into a
// different prefix from token one.

export const SIDE_TOOL_POLICY_EXTENSION_NAME = "pi-web-side-tool-policy";

export function sideToolBlockReason(toolName: string): string {
  return `"${toolName}" was blocked: this side chat only runs ${SIDE_TOOLS.join(", ")} (ADR 0007). Do the work with those tools.`;
}

/**
 * The policy of a side chat's session. It blocks every call to a tool the
 * side chat cannot run, whatever tools its request named, and lets the rest
 * through unchanged. A side chat registers no codemode and no MCP, so the
 * only calls it can be asked to block are its own.
 */
export function createSideChatToolPolicyExtension(): InlineExtension {
  return {
    name: SIDE_TOOL_POLICY_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("tool_call", (event) => {
        if (SIDE_TOOLS.includes(event.toolName)) return undefined;
        return { block: true, reason: sideToolBlockReason(event.toolName) };
      });
    },
  };
}
