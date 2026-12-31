import path from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isPathWithinRoots } from "./path-security";
import { samePath } from "./paths";

/** The context files pi looks for in each folder (`loadContextFileFromDir()`, its resource loader). */
const CONTEXT_FILE_NAMES = new Set(["AGENTS.override.md", "AGENTS.md", "AGENTS.MD", "CLAUDE.md", "CLAUDE.MD"]);

/**
 * Whether pi reads this path as instructions of the user's own for a project
 * Pi Web may open: a context file in the agent dir or in a folder above an
 * allowed root (the System panel shows both), or a prompt template in the
 * agent dir's `prompts/`. Those lie outside the roots. Decided by the path
 * alone, so a tab still opens after its session's runtime is gone.
 */
export function isInstructionFile(filePath: string, allowedRoots: Set<string>): boolean {
  const directory = path.dirname(filePath);
  const name = path.basename(filePath);
  const agentDir = getAgentDir();
  if (CONTEXT_FILE_NAMES.has(name)) {
    if (samePath(directory, agentDir)) return true;
    const holder = new Set([directory]);
    for (const root of allowedRoots) if (isPathWithinRoots(root, holder)) return true;
    return false;
  }
  return name.endsWith(".md") && samePath(directory, path.join(agentDir, "prompts"));
}

/**
 * The roots to check an edit of exactly this file against: an instruction
 * file's own folder joins them, so the save goes through the same checks as a
 * project file's. Never use them for another path, or to list, move or delete.
 */
export function editRootsFor(filePath: string, allowedRoots: Set<string>): Set<string> {
  return isInstructionFile(filePath, allowedRoots)
    ? new Set([...allowedRoots, path.dirname(filePath)])
    : allowedRoots;
}
