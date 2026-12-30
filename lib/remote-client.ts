export interface RemoteStatus {
  configured: boolean;
  connected: boolean;
  state: {
    version?: number;
    connected?: boolean;
    command?: string;
    cwd?: string;
    host?: string;
    port?: number;
    username?: string;
    label?: string;
    trustedHostKey?: string;
  } | null;
}

export const REMOTE_STATUS_EVENT = "pi-web:remote-status";

export interface RemoteStatusEventDetail {
  sessionId: string;
  status: RemoteStatus | null;
}

export async function fetchRemoteStatus(sessionId: string): Promise<RemoteStatus> {
  const res = await fetch(`/api/remote?sessionId=${encodeURIComponent(sessionId)}`);
  if (!res.ok) throw new Error(`Failed to load remote status (HTTP ${res.status})`);
  return res.json() as Promise<RemoteStatus>;
}

export async function postRemoteAction(
  sessionId: string,
  action: string,
  extra: Record<string, unknown> = {},
): Promise<RemoteStatus> {
  const res = await fetch("/api/remote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, action, ...extra }),
  });
  const data = await res.json().catch(() => ({})) as RemoteStatus & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `Remote request failed (HTTP ${res.status})`);
  return data;
}

export function notifyRemoteStatus(sessionId: string, status: RemoteStatus | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<RemoteStatusEventDetail>(REMOTE_STATUS_EVENT, {
    detail: { sessionId, status },
  }));
}
