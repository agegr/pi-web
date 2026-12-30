/** Key used for a remote connection chosen on a fresh, not-yet-created session. */
export function pendingRemoteSessionId(cwd: string | null | undefined): string | null {
  return cwd ? `pending:${cwd}` : null;
}
