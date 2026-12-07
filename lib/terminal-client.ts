import type { TerminalListEntry } from "./terminal-manager";

/** A failed terminal request; `status` is the HTTP status (a 404: the terminal is gone). */
export class TerminalRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function terminalRequest(path: string, options?: RequestInit): Promise<{ id?: string; cwd?: string }> {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(15_000) });
  const data = await response.json().catch(() => {
    throw new TerminalRequestError(`Terminal request failed (HTTP ${response.status}): server returned an empty or invalid JSON response. Check the pi-web server log.`, response.status);
  });
  if (!data || typeof data !== "object") throw new TerminalRequestError(`Terminal request failed (HTTP ${response.status}): invalid JSON response. Check the pi-web server log.`, response.status);
  if (!response.ok) throw new TerminalRequestError(data.error ?? `HTTP ${response.status}`, response.status);
  return data;
}

/** `GET /api/terminal`'s answer, or null for anything else. Pure, for tests. */
export function parseTerminalList(data: unknown): TerminalListEntry[] | null {
  const terminals = (data as { terminals?: unknown } | null)?.terminals;
  if (!Array.isArray(terminals)) return null;
  const entries: TerminalListEntry[] = [];
  for (const entry of terminals) {
    if (!entry || typeof entry.id !== "string" || typeof entry.cwd !== "string" || !entry.cwd
      || !Number.isSafeInteger(entry.attached) || entry.attached < 0) return null;
    entries.push({ id: entry.id, cwd: entry.cwd, attached: entry.attached, exited: entry.exited === true });
  }
  return entries;
}

/** Every terminal on the server (`GET /api/terminal`), or null when the request failed. */
export async function fetchTerminalList(): Promise<TerminalListEntry[] | null> {
  try {
    const response = await fetch("/api/terminal", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return null;
    return parseTerminalList(await response.json());
  } catch {
    return null;
  }
}

export function createTerminalWriter(id: string, onError: (error: Error) => void) {
  let pending = Promise.resolve();
  let stopped = false;
  let bufferedInput: { type: "input"; data: string } | null = null;
  const enqueue = (body: Record<string, unknown>) => {
    if (stopped) return;
    pending = pending.then(async () => {
      if (stopped) return;
      if (body === bufferedInput) bufferedInput = null;
      await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }).catch((error: Error) => {
      // Delivery is ambiguous after a network error. Never replay shell input.
      stopped = true;
      onError(error);
    });
  };
  return {
    write(data: string) {
      if (stopped) return;
      for (const chunk of data.match(/[\s\S]{1,32768}/gu) ?? []) {
        if (bufferedInput && bufferedInput.data.length + chunk.length <= 65536) bufferedInput.data += chunk;
        else {
          bufferedInput = { type: "input", data: chunk };
          enqueue(bufferedInput);
        }
      }
    },
    resize(cols: number, rows: number) {
      bufferedInput = null;
      enqueue({ type: "resize", cols, rows });
    },
    stop() { stopped = true; bufferedInput = null; return pending; },
  };
}
