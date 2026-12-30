import { getLiveRpcSession, getStartingSessionManager } from "./rpc-manager";
import { getSessionEntries, readLatestSessionEntryId, resolveSessionPath } from "./session-reader";
export { isFilePathReferencedByEntries, isFilePathReferencedByMessage } from "./session-file-references-core";
import {
  isBashOutputPathReferencedByEntries,
  isFilePathReferencedByEntries,
  isFilePathReferencedByMessage,
  isValidSessionId,
} from "./session-file-references-core";

function hasExternalDiskAppend(live: NonNullable<ReturnType<typeof getLiveRpcSession>>): boolean {
  if (!live.sessionFile) return false;
  const diskLatestId = readLatestSessionEntryId(live.sessionFile);
  return Boolean(diskLatestId && !live.inner.sessionManager.getEntry(diskLatestId));
}

export async function isFilePathReferencedBySession(filePath: string, sessionId: string | null): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  try {
    const live = getLiveRpcSession(sessionId);
    if (live) {
      if (isFilePathReferencedByMessage(filePath, live.streamingMessage)) return true;
      if (isFilePathReferencedByEntries(filePath, live.inner.sessionManager.getEntries())) return true;
      return hasExternalDiskAppend(live)
        ? isFilePathReferencedByEntries(filePath, getSessionEntries(live.sessionFile))
        : false;
    }
    const starting = getStartingSessionManager(sessionId);
    if (starting) return isFilePathReferencedByEntries(filePath, starting.getEntries());
    const sessionPath = await resolveSessionPath(sessionId);
    if (!sessionPath) return false;
    return isFilePathReferencedByEntries(filePath, getSessionEntries(sessionPath));
  } catch {
    return false;
  }
}

export async function isBashOutputPathReferencedBySession(filePath: string, sessionId: string | null): Promise<boolean> {
  if (!isValidSessionId(sessionId)) return false;
  try {
    const live = getLiveRpcSession(sessionId);
    if (live) {
      if (live.hasPendingBashOutputPath(filePath)) return true;
      if (isBashOutputPathReferencedByEntries(filePath, live.inner.sessionManager.getEntries())) return true;
      return hasExternalDiskAppend(live)
        ? isBashOutputPathReferencedByEntries(filePath, getSessionEntries(live.sessionFile))
        : false;
    }
    const starting = getStartingSessionManager(sessionId);
    if (starting) return isBashOutputPathReferencedByEntries(filePath, starting.getEntries());
    const sessionPath = await resolveSessionPath(sessionId);
    if (!sessionPath) return false;
    return isBashOutputPathReferencedByEntries(filePath, getSessionEntries(sessionPath));
  } catch {
    return false;
  }
}
