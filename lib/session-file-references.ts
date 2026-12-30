import { HOME_FOLDER } from "./file-links";
import { getLiveRpcSession } from "./rpc-manager";
import { getSessionEntries, openSessionManager, resolveSessionPath } from "./session-reader";
export { isFilePathReferencedByEntries } from "./session-file-references-core";
import {
  isBashOutputPathReferencedByEntries,
  isFilePathReferencedByEntries,
  isFilePathReferencedByMessage,
  isValidSessionId,
} from "./session-file-references-core";

const homeFolderOf = (cwd: string | undefined) => cwd?.match(HOME_FOLDER)?.[0];

export async function isFilePathReferencedBySession(filePath: string, sessionId: string | null): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  try {
    // The reply being streamed reaches the file only as it ends; its images load before.
    const live = getLiveRpcSession(sessionId);
    if (isFilePathReferencedByMessage(filePath, live?.streamingMessage, homeFolderOf(live?.cwd))) return true;
    const sessionPath = await resolveSessionPath(sessionId);
    if (!sessionPath) return false;
    const manager = openSessionManager(sessionPath);
    return isFilePathReferencedByEntries(filePath, manager.getEntries(), homeFolderOf(manager.getCwd()));
  } catch {
    return false;
  }
}

export async function isBashOutputPathReferencedBySession(filePath: string, sessionId: string | null): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  try {
    // A command run beside a run reaches the file only once the run settles.
    if (getLiveRpcSession(sessionId)?.hasBashOutputPath(filePath)) return true;
    const sessionPath = await resolveSessionPath(sessionId);
    if (!sessionPath) return false;
    return isBashOutputPathReferencedByEntries(filePath, getSessionEntries(sessionPath));
  } catch {
    return false;
  }
}
