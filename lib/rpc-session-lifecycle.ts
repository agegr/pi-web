import type { DebugSessionLifecycle } from "./debug-types";

// Each session id's wrapper starts and closes, recorded for the Debug panel by the
// registry (`lib/rpc-manager.ts`) and by the wrapper itself when it closes.

/**
 * Each session id's wrapper starts and last close, for the debug panel: a wrapper reaped and
 * rebuilt reads apart from one that stayed up. On globalThis, as the registry, so a hot reload
 * keeps it; bounded, oldest first, never dropping an id that still has a wrapper.
 */
const SESSION_LIFECYCLE_KEY = Symbol.for("pi-web:session-lifecycle");
const SESSION_LIFECYCLE_LIMIT = 1000;

export function readSessionLifecycles(): Map<string, DebugSessionLifecycle> | null {
  const existing = (globalThis as Record<PropertyKey, unknown>)[SESSION_LIFECYCLE_KEY];
  return existing instanceof Map ? existing as Map<string, DebugSessionLifecycle> : null;
}

// Bookkeeping only: a failure here must never keep a wrapper from starting.
export function recordSessionStart(sessionId: string): void {
  try {
    let lifecycles = readSessionLifecycles();
    if (!lifecycles) {
      lifecycles = new Map();
      (globalThis as Record<PropertyKey, unknown>)[SESSION_LIFECYCLE_KEY] = lifecycles;
    }
    const now = Date.now();
    const previous = lifecycles.get(sessionId);
    lifecycles.delete(sessionId);
    lifecycles.set(sessionId, {
      starts: (typeof previous?.starts === "number" ? previous.starts : 0) + 1,
      firstStartedAt: typeof previous?.firstStartedAt === "number" ? previous.firstStartedAt : now,
      lastStartedAt: now,
      lastClosedAt: typeof previous?.lastClosedAt === "number" ? previous.lastClosedAt : null,
    });
    const sessions = globalThis.__piSessions;
    for (const id of lifecycles.keys()) {
      if (lifecycles.size <= SESSION_LIFECYCLE_LIMIT) break;
      if (id !== sessionId && !sessions?.has(id)) lifecycles.delete(id);
    }
  } catch {
    // The panel shows no history for this id.
  }
}

// Called from finishDispose(): it must never throw past resolveDisposed().
export function recordSessionClosed(wrapper: { readonly sessionId: string }): void {
  try {
    const lifecycle = readSessionLifecycles()?.get(wrapper.sessionId);
    if (lifecycle) lifecycle.lastClosedAt = Date.now();
  } catch {
    // The panel shows no close time for this id.
  }
}
