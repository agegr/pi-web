/**
 * Puts a page's terminal input back in the order it was typed.
 *
 * The page sends a few input requests side by side, so that a key does not wait a round trip for
 * the one before it (#2383), and they may arrive in any order. Each carries its writer's id and a
 * seq: one that is early is held, with its response, until those before it are in the PTY. One
 * that never comes is not skipped: the writer ends, and what it held or sends later is refused,
 * so a command never runs with a piece missing.
 *
 * A web card's channel (`lib/web-card-channel.ts`) sends the same way, with bytes for text.
 */

export const TERMINAL_WRITER_ID = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * How long input is held for the one before it. A lost packet is sent again after a second or
 * more, twice that the next time, and only one of the page's connections waits for it. Shorter
 * than the page's own limit on a request (15 s), so the page is told why.
 */
export const TERMINAL_INPUT_GAP_MS = 10_000;

interface HeldInput<T> {
  data: T;
  applied: Promise<boolean>;
  resolve: (applied: boolean) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One page's input. It stays until the terminal ends: a page that is quiet for hours goes on where it was. */
export interface TerminalInputState<T = string> {
  expectedSeq: number;
  held: Map<number, HeldInput<T>>;
  ended: boolean;
}

function endWriter<T>(state: TerminalInputState<T>): void {
  state.ended = true;
  for (const input of state.held.values()) {
    clearTimeout(input.timer);
    input.resolve(false);
  }
  state.held.clear();
}

/** Answers every held request when the terminal is closed or its shell exits. */
export function clearTerminalInputWriters<T>(writers: Map<string, TerminalInputState<T>>): void {
  for (const state of writers.values()) endWriter(state);
  writers.clear();
}

/**
 * Writes one input once every input before it is written. Resolves to true then, and to false
 * when it is refused; rejects with the PTY's own error.
 */
export function orderedTerminalInput<T = string>(
  writers: Map<string, TerminalInputState<T>>,
  writerId: string,
  seq: number,
  data: T,
  write: (data: T) => void,
): Promise<boolean> {
  let state = writers.get(writerId);
  if (!state) {
    state = { expectedSeq: 1, held: new Map(), ended: false };
    writers.set(writerId, state);
  }
  // A browser sends a request again by itself when a reused connection closes under it: the input
  // is not typed twice, and both requests get the one answer.
  if (seq < state.expectedSeq) return Promise.resolve(true);
  if (state.ended) return Promise.resolve(false);
  const same = state.held.get(seq);
  if (same) return same.applied;

  const { held } = state;
  let resolve!: HeldInput<T>["resolve"];
  let reject!: HeldInput<T>["reject"];
  const applied = new Promise<boolean>((onApplied, onError) => { resolve = onApplied; reject = onError; });
  const timer = setTimeout(endWriter<T>, TERMINAL_INPUT_GAP_MS, state);
  timer.unref?.();
  held.set(seq, { data, applied, resolve, reject, timer });

  for (let input = held.get(state.expectedSeq); input; input = held.get(state.expectedSeq)) {
    held.delete(state.expectedSeq);
    clearTimeout(input.timer);
    try {
      write(input.data);
      state.expectedSeq += 1;
      input.resolve(true);
    } catch (error) {
      input.reject(error);
      endWriter(state);
    }
  }
  return applied;
}
