/**
 * Tool-name predicates shared by the chat views.
 *
 * Pi's built-in names are plain `write` / `edit`, but MCP servers expose the
 * same operations under prefixed or namespaced names, so each predicate also
 * accepts the common decorated forms.
 */

export function isWriteToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return name === "write" ||
    name.startsWith("write_") ||
    name.endsWith(".write") ||
    name.endsWith("_write");
}

export function isEditToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return name === "edit" ||
    name.startsWith("edit_") ||
    name.endsWith(".edit") ||
    name.endsWith("_edit") ||
    name.includes("str_replace") ||
    name.includes("replace_editor");
}

/** Codex-style patch tools (e.g. the pi-apply-patch extension). */
export function isApplyPatchToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return name === "apply_patch" ||
    name.startsWith("apply_patch_") ||
    name.endsWith(".apply_patch") ||
    name.endsWith("_apply_patch");
}

/**
 * The shell tools, whose `command` input is a shell command line.
 * `bash (local)` is what a bash command the user typed in the composer shows as.
 */
const SHELL_TOOL_NAMES = new Set(["bash", "powershell", "bash (local)"]);

export function isShellToolName(toolName: string): boolean {
  return SHELL_TOOL_NAMES.has(toolName.toLowerCase());
}

/**
 * `read` and its decorated forms, the tool whose result is a file's content.
 */
export function isReadToolName(toolName: string): boolean {
  const name = toolName.toLowerCase();
  return name === "read" ||
    name.startsWith("read_") ||
    name.endsWith(".read") ||
    name.endsWith("_read");
}
