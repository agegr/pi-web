import { getModelRuntimeWithExtensions } from "./model-runtime";
import { listAllSessions, listSessionSummaries } from "./session-reader";

/** A stuck extension factory must not keep the server from listening. */
const WARMUP_TIMEOUT_MS = 20_000;

declare global {
  var __piWebServerWarmup: Promise<void> | undefined;
}

/**
 * Build the process-shared model runtime and scan the session list once at
 * startup. Without this the first /api/models loads every extension (seconds,
 * blocking the event loop) and the first /api/sessions scans every session
 * file, so the first page after a restart waits on both. Failures are
 * swallowed: each route rebuilds on demand and reports its own error.
 */
export function warmServerCaches(): Promise<void> {
  return (globalThis.__piWebServerWarmup ??= (async () => {
    await Promise.allSettled([
      getModelRuntimeWithExtensions(),
      listSessionSummaries().then(() => listAllSessions()),
    ]);
  })());
}

/** Wait for the warmup, but never longer than timeoutMs. */
export async function warmServerCachesWithin(timeoutMs = WARMUP_TIMEOUT_MS): Promise<void> {
  await Promise.race([
    warmServerCaches(),
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
}
