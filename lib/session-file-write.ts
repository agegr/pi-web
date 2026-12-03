import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { SessionManager } from "@earendil-works/pi-coding-agent";

/**
 * Write the file of a session pi has not written yet: pi writes it only once the
 * session holds a user or assistant message, and since pi 1.8 creates its folder
 * only then too (`SessionManager` no longer does when it is created or opened).
 * The file must not exist. False, writing nothing, when the session has no header.
 */
export function writeUnflushedSession(
  manager: Pick<SessionManager, "getHeader" | "getEntries">,
  sessionFile: string,
): boolean {
  const header = manager.getHeader();
  if (!header) return false;
  const content = [header, ...manager.getEntries()].map((entry) => JSON.stringify(entry)).join("\n") + "\n";
  mkdirSync(dirname(sessionFile), { recursive: true });
  writeFileSync(sessionFile, content, { encoding: "utf8", flag: "wx" });
  return true;
}
