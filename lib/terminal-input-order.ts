/**
 * Bounded reorder buffer for pipelined terminal input.
 *
 * The browser sends input POSTs with a writerId and a monotonic seq, keeping a few
 * requests in flight so a keystroke no longer waits for the previous one's full RTT.
 * HTTP requests can arrive out of order, so this module writes to the PTY strictly in
 * seq order. A missing seq is never skipped: on timeout, overflow or PTY failure the
 * writer is poisoned and every buffered and subsequent input is refused, so ambiguous
 * input is never replayed (#2383).
 */

export const TERMINAL_WRITER_ID = /^[a-zA-Z0-9_-]{1,64}$/;
export const TERMINAL_INPUT_GAP_MS = 2000;
export const TERMINAL_REORDER_LIMIT = 64;
export const TERMINAL_REORDER_BYTES = 256 * 1024;
const MAX_WRITERS = 16;

interface PendingInput {
  data: string;
  resolve: (applied: boolean) => void;
}

export interface TerminalInputState {
  expectedSeq: number;
  buffered: Map<number, PendingInput>;
  bufferedBytes: number;
  poisoned: boolean;
  gapTimer: ReturnType<typeof setTimeout> | null;
}

export function newTerminalInputState(): TerminalInputState {
  return { expectedSeq: 1, buffered: new Map(), bufferedBytes: 0, poisoned: false, gapTimer: null };
}

export function clearTerminalInputState(state: TerminalInputState, applied = false): void {
  state.poisoned = true;
  if (state.gapTimer) clearTimeout(state.gapTimer);
  state.gapTimer = null;
  for (const pending of state.buffered.values()) pending.resolve(applied);
  state.buffered.clear();
  state.bufferedBytes = 0;
}

/** Releases every held request when the terminal is killed or its shell exits. */
export function clearTerminalInputWriters(writers: Map<string, TerminalInputState>): void {
  for (const state of writers.values()) clearTerminalInputState(state);
  writers.clear();
}

/** Bounds the number of writers tracked for one terminal. */
function acquireWriter(writers: Map<string, TerminalInputState>, writerId: string): TerminalInputState {
  const existing = writers.get(writerId);
  if (existing) return existing;
  if (writers.size >= MAX_WRITERS) {
    let oldest: TerminalInputState | null = null;
    let oldestId = "";
    for (const [id, state] of writers) {
      if (!oldest || state.expectedSeq < oldest.expectedSeq) {
        oldest = state;
        oldestId = id;
      }
    }
    if (oldest) {
      clearTerminalInputState(oldest);
      writers.delete(oldestId);
    }
  }
  const state = newTerminalInputState();
  writers.set(writerId, state);
  return state;
}

/**
 * Applies one ordered input chunk, holding its response until its seq is written to the
 * PTY. Returns true when applied; false when the writer was poisoned. `apply` returns
 * false or throws when the PTY is gone.
 */
export async function orderedTerminalInput(
  writers: Map<string, TerminalInputState>,
  writerId: string,
  seq: number,
  data: string,
  apply: (data: string) => boolean,
): Promise<boolean> {
  const state = acquireWriter(writers, writerId);
  if (state.poisoned) return false;
  // A retry of an already applied seq is a duplicate; applying it again would type twice.
  if (seq < state.expectedSeq) return true;

  if (seq > state.expectedSeq) {
    if (state.buffered.size >= TERMINAL_REORDER_LIMIT || state.bufferedBytes + data.length > TERMINAL_REORDER_BYTES) {
      clearTerminalInputState(state);
      return false;
    }
    return new Promise<boolean>((resolve) => {
      state.buffered.set(seq, { data, resolve });
      state.bufferedBytes += data.length;
      if (!state.gapTimer) {
        state.gapTimer = setTimeout(() => clearTerminalInputState(state), TERMINAL_INPUT_GAP_MS);
        state.gapTimer.unref?.();
      }
    });
  }

  return new Promise<boolean>((resolve) => {
    let applied = false;
    try {
      applied = apply(data);
    } catch {
      applied = false;
    }
    state.expectedSeq += 1;
    if (!applied) {
      clearTerminalInputState(state);
      resolve(false);
      return;
    }
    resolve(true);
    while (!state.poisoned && state.buffered.has(state.expectedSeq)) {
      const pending = state.buffered.get(state.expectedSeq)!;
      state.buffered.delete(state.expectedSeq);
      state.bufferedBytes -= pending.data.length;
      state.expectedSeq += 1;
      let ok = false;
      try {
        ok = apply(pending.data);
      } catch {
        ok = false;
      }
      if (!ok) {
        pending.resolve(false);
        clearTerminalInputState(state);
        break;
      }
      pending.resolve(true);
    }
    if (state.buffered.size === 0 && state.gapTimer) {
      clearTimeout(state.gapTimer);
      state.gapTimer = null;
    }
  });
}
