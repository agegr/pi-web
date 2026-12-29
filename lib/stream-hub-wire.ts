/**
 * What the browser's one shared connection says to the server and back (docs/agents/sessions.md,
 * "One connection for a browser's event streams"). Client and server.
 *
 * `POST /api/streams?id=<hub>` answers with the stream, `PATCH` of the same address changes what
 * it carries. The stream is SSE as the routes behind it write it, each block behind one more field,
 * `c:<channel>`; a block with `x:` is the hub's own word on that channel, and the comment
 * without a channel says that the connection is alive.
 */

export const STREAM_HUB_ID = /^[a-f0-9]{32}$/;
/** How often the server writes something even when nothing happens. */
export const STREAM_HUB_HEARTBEAT_MS = 15_000;
/** One browser's streams at a time: far more than its tabs open, and a bound for a request gone wrong. */
export const STREAM_HUB_MAX_CHANNELS = 256;

/** How often a page and the shared worker tell each other that they are there; a hidden page's timers run once a minute at worst. */
export const PAGE_ALIVE_MS = 30_000;

/** How much a page takes before it says so, and how much it may owe before its streams are closed. */
export const PAGE_TAKEN_CHARS = 256 * 1024;
export const PAGE_BACKLOG_LIMIT_CHARS = 16 * 1024 * 1024;

export interface StreamHubChanges {
  open?: { channel: number; url: string }[];
  close?: number[];
}

export function parseStreamHubChanges(value: unknown): Required<StreamHubChanges> | null {
  if (typeof value !== "object" || value === null) return null;
  const { open = [], close = [] } = value as { open?: unknown; close?: unknown };
  if (!Array.isArray(open) || !Array.isArray(close) || !close.every(Number.isSafeInteger)) return null;
  const channels: { channel: number; url: string }[] = [];
  for (const entry of open as { channel?: unknown; url?: unknown }[]) {
    if (!Number.isSafeInteger(entry?.channel) || typeof entry.url !== "string") return null;
    channels.push({ channel: entry.channel as number, url: entry.url });
  }
  return { open: channels, close: close as number[] };
}
