/**
 * Input requests under way at once. Over HTTP/1.1 a browser opens six connections to a host for all
 * of its tabs, and the event streams hold theirs for good: two for a page with a terminal.
 */
const MAX_IN_FLIGHT_INPUT = 3;
const MAX_INPUT_BODY = 65536;
/** How long a page that found fewer connections free stays at fewer requests before it tries again. */
const FEWER_REQUESTS_MS = 60_000;

export async function terminalRequest(path: string, options?: RequestInit): Promise<{ id?: string; cwd?: string }> {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(15_000) });
  const data = await response.json().catch(() => {
    throw new Error(`Terminal request failed (HTTP ${response.status}): server returned an empty or invalid JSON response. Check the pi-web server log.`);
  });
  if (!data || typeof data !== "object") throw new Error(`Terminal request failed (HTTP ${response.status}): invalid JSON response. Check the pi-web server log.`);
  if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
  return data;
}

/**
 * How many of a terminal's requests can really be under way at once. With other Pi Web tabs open
 * fewer connections may be left, and requests past those wait in the browser one behind another,
 * a key in each: with three more tabs typing took twice as long as one request at a time did. The
 * browser tells how long it kept each one waiting. Three in a row is a shortage; one or two are
 * the first keys after a pause, sent while more connections open. A web card's channel sends
 * the same way (`lib/web-card-channel-client.ts`).
 */
export function watchConnections(url: string) {
  let limit = MAX_IN_FLIGHT_INPUT;
  let loweredAt = 0;
  let waits = 0;
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as PerformanceResourceTiming[]) {
      // One sent before the limit changed says nothing about the new one.
      if (!entry.name.endsWith(url) || entry.startTime < loweredAt) continue;
      const waited = entry.requestStart - entry.fetchStart - (entry.connectEnd - entry.connectStart);
      waits = waited > 20 ? waits + 1 : 0;
      if (waits < 3 || limit === 1) continue;
      limit -= 1;
      loweredAt = performance.now();
      waits = 0;
    }
  });
  observer.observe({ type: "resource" });
  return {
    limit() {
      if (performance.now() - loweredAt > FEWER_REQUESTS_MS) limit = MAX_IN_FLIGHT_INPUT;
      return limit;
    },
    stop: () => observer.disconnect(),
  };
}

/**
 * Sends a terminal's input and size. An input does not wait for the answer to the one before it,
 * which would hold a key up for as long as a round trip (#2383): each carries this writer's id and
 * a seq, and the server types them in that order (`lib/terminal-input-order.ts`). What is typed
 * while as many as may be are out goes together in the next one. Sizes go one at a time beside the
 * input, only the newest waiting, so dragging the panel's edge holds no key up.
 */
export function createTerminalWriter(id: string, onError: (error: Error) => void) {
  const url = `/api/terminal/${encodeURIComponent(id)}`;
  // randomUUID() exists only on a secure page, which plain HTTP on a local network is not.
  const writerId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const connections = watchConnections(url);
  const inFlight = new Set<Promise<unknown>>();
  const inputQueue: { seq: number; data: string }[] = [];
  let seq = 0;
  let inFlightInput = 0;
  let pendingResize: { cols: number; rows: number } | null = null;
  let resizing = false;
  let stopped = false;

  const halt = () => {
    stopped = true;
    inputQueue.length = 0;
    pendingResize = null;
    connections.stop();
  };

  const fail = (error: Error) => {
    if (stopped) return;
    // Delivery is ambiguous after a network error. Never replay shell input.
    halt();
    onError(error);
  };

  const send = (body: Record<string, unknown>, answered: () => void) => {
    const request = terminalRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    inFlight.add(request);
    void request.then(() => {
      inFlight.delete(request);
      answered();
    }, fail);
  };

  const flushInput = () => {
    while (inFlightInput < connections.limit() && inputQueue.length > 0) {
      inFlightInput += 1;
      send({ type: "input", writerId, ...inputQueue.shift()! }, () => {
        inFlightInput -= 1;
        flushInput();
      });
    }
  };

  const flushResize = () => {
    if (resizing || !pendingResize) return;
    resizing = true;
    const size = pendingResize;
    pendingResize = null;
    send({ type: "resize", ...size }, () => {
      resizing = false;
      flushResize();
    });
  };

  return {
    write(data: string) {
      if (stopped) return;
      for (const chunk of data.match(/[\s\S]{1,32768}/gu) ?? []) {
        const last = inputQueue.at(-1);
        if (last && last.data.length + chunk.length <= MAX_INPUT_BODY) last.data += chunk;
        else inputQueue.push({ seq: ++seq, data: chunk });
      }
      // Once this task is over: xterm may write several times in one (its answers to a program's
      // questions, a mouse wheel's steps), and those go together.
      queueMicrotask(flushInput);
    },
    resize(cols: number, rows: number) {
      if (stopped) return;
      pendingResize = { cols, rows };
      flushResize();
    },
    /**
     * Drops what has not been sent. Resolves once all that was sent is answered, or as soon as one
     * of them has failed: the server may hold the input behind a lost one for seconds.
     */
    stop(): Promise<void> {
      halt();
      return Promise.all(inFlight).then(() => {}, () => {});
    },
  };
}
