const MAX_IN_FLIGHT_INPUT = 3;
const MAX_INPUT_BODY = 65536;

export async function terminalRequest(path: string, options?: RequestInit): Promise<{ id?: string; cwd?: string }> {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(15_000) });
  const data = await response.json().catch(() => {
    throw new Error(`Terminal request failed (HTTP ${response.status}): server returned an empty or invalid JSON response. Check the pi-web server log.`);
  });
  if (!data || typeof data !== "object") throw new Error(`Terminal request failed (HTTP ${response.status}): invalid JSON response. Check the pi-web server log.`);
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

function newWriterId(): string {
  const crypto = globalThis.crypto;
  if (crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Sends terminal input in ordered, small-concurrency POSTs instead of one serial chain.
 * Each input carries a writerId and a monotonic seq; the server writes to the PTY in seq
 * order and refuses a gap rather than replaying ambiguous input. Resizes use a separate
 * single-flight, coalescing channel so a drag cannot queue ahead of keystrokes (#2383).
 */
export function createTerminalWriter(id: string, onError: (error: Error) => void) {
  const url = `/api/terminal/${encodeURIComponent(id)}`;
  const writerId = newWriterId();
  let seq = 0;
  let stopped = false;
  let active = 0;
  let idle: (() => void) | null = null;
  let inFlightInput = 0;
  const inputQueue: { seq: number; data: string }[] = [];
  let resizeInFlight = false;
  let pendingResize: { cols: number; rows: number } | null = null;

  const fail = (error: Error) => {
    if (stopped) return;
    stopped = true;
    inputQueue.length = 0;
    pendingResize = null;
    // Delivery is ambiguous after a network error. Never replay shell input.
    onError(error);
  };

  const track = (request: Promise<unknown>): Promise<void> => {
    active += 1;
    return request.then(() => {}, fail).finally(() => {
      active -= 1;
      if (active === 0 && idle) {
        const done = idle;
        idle = null;
        done();
      }
    });
  };

  const send = (body: Record<string, unknown>) => track(terminalRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));

  const flushInput = () => {
    if (stopped) return;
    while (inFlightInput < MAX_IN_FLIGHT_INPUT && inputQueue.length > 0) {
      const item = inputQueue.shift()!;
      inFlightInput += 1;
      void send({ type: "input", data: item.data, writerId, seq: item.seq })
        .finally(() => {
          inFlightInput -= 1;
          flushInput();
        });
    }
  };

  const flushResize = () => {
    if (stopped || resizeInFlight || !pendingResize) return;
    const next = pendingResize;
    pendingResize = null;
    resizeInFlight = true;
    void send({ type: "resize", ...next })
      .finally(() => {
        resizeInFlight = false;
        flushResize();
      });
  };

  return {
    write(data: string) {
      if (stopped) return;
      for (const chunk of data.match(/[\s\S]{1,32768}/gu) ?? []) {
        const tail = inputQueue.at(-1);
        if (tail && tail.data.length + chunk.length <= MAX_INPUT_BODY) tail.data += chunk;
        else inputQueue.push({ seq: ++seq, data: chunk });
      }
      flushInput();
    },
    resize(cols: number, rows: number) {
      if (stopped) return;
      // Only the newest dimensions matter while a drag produces resizes faster than the network.
      pendingResize = { cols, rows };
      flushResize();
    },
    stop() {
      stopped = true;
      inputQueue.length = 0;
      pendingResize = null;
      return active === 0 ? Promise.resolve() : new Promise<void>((resolve) => { idle = resolve; });
    },
  };
}
