/**
 * A pi extension that cannot be imported must not take the web server down.
 *
 * The SDK already survives a bad extension: `loadExtension` catches the import
 * failure and `loadExtensionsInternal` reports it as an error next to the
 * extensions that did load (`@earendil-works/pi-coding-agent`'s
 * `dist/core/extensions/loader.js`). `/api/models` wraps the load in a
 * `try`/`catch` too. Neither runs when the failure escapes through Node's own
 * promise machinery: an extension import that throws while the import promise
 * is being resolved reaches `node:internal/async_hooks`' `fatalError`, which
 * calls `process.exit(1)` from inside Node, and no `try`/`catch`,
 * `uncaughtException` or `unhandledRejection` handler can see it.
 *
 * Reproduced with a settings.json whose `packages` include `pi-smart-fetch`:
 * its bundle runs an esbuild CommonJS shim that raises
 * `Error: Dynamic require of "path" is not supported` through
 * `jiti` → `loadExtensionModule` → `createAgentSessionServices` → the
 * `/api/models` handler, and the first request kills `next dev`. Swallowing
 * that one exit leaves the SDK's own catch to do its job: `/api/models`
 * answered 200 with the model list and the server kept serving.
 *
 * Only an exit that Node's async hooks raise is ignored, and only for code 1.
 * The predicate is process-wide: any throw inside an async hook loses its
 * `process.exit(1)`, not only an extension import, and the warning is the only
 * trace of it. Next's own shutdown (`next/dist/server/lib/start-server.js`,
 * code 143), a plain `process.exit(0)` and every other exit keep their meaning,
 * and `MAX_IGNORED_EXITS` lets Node die if the hooks keep raising.
 */

/** Marks an `exit` this module already wrapped, so a second registration is a no-op. */
const GUARDED: unique symbol = Symbol.for("pi-web.async-hook-fatal-exit");

/**
 * Ignored exits before Node is allowed to die after all. A hook that throws on
 * every promise resolution would otherwise turn the crash into a hot loop that
 * logs without end: the fourth fatal exit goes through and stops the process.
 */
const MAX_IGNORED_EXITS = 3;

/**
 * The frame Node adds when its async-hook error path calls `process.exit`.
 * A stack without it is some other exit and passes through untouched.
 */
const ASYNC_HOOK_FATAL_FRAME = /at fatalError \(node:internal\/async_hooks:/;

export interface ExitTarget {
  exit(code?: number | string | null): unknown;
}

export interface AsyncHookFatalExitOptions {
  /** Where the warning goes; the server log by default. */
  log?: (message: string) => void;
  /** The stack of the `exit` call; a real one by default, injected by the tests. */
  stack?: () => string | undefined;
}

/**
 * True for the one exit this guard ignores: code 1, raised from Node's async
 * hook error path. Everything else is a real shutdown and must proceed.
 */
export function isAsyncHookFatalExit(code: number | string | null | undefined, stack: string | undefined): boolean {
  return code === 1 && typeof stack === "string" && ASYNC_HOOK_FATAL_FRAME.test(stack);
}

/**
 * True for a frame of this guard itself, in source or in a bundled build where
 * the file name is gone and only the wrapper shows.
 */
function isGuardFrame(frame: string): boolean {
  return frame.includes("async-hook-fatal-exit") || frame.includes("process.guarded");
}

/**
 * The caller's stack, trimmed to the frames that name the work in progress, so
 * the warning says which extension load died instead of quoting Node internals
 * or this guard.
 */
function describeCallSite(stack: string | undefined): string {
  if (!stack) return "an unknown call site";
  const frames = stack
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at "))
    .map((line) => line.slice("at ".length).replace(/^async /, ""))
    // Node's own frames (async_hooks, module jobs, promise hooks) say how the
    // exit was raised, never which extension load raised it.
    .filter((frame) => !frame.includes("node:internal"));
  // Everything below the guard is the work that died; everything above it is
  // the guard's own bookkeeping.
  const guardIndex = frames.reduce((last, frame, index) => (isGuardFrame(frame) ? index : last), -1);
  const callers = guardIndex >= 0 ? frames.slice(guardIndex + 1) : frames;
  return callers.length > 0 ? callers.slice(0, 4).join(" ← ") : "Node's async hooks";
}

/**
 * Ignore the fatal exit an extension import raises through Node's async hooks,
 * and warn once per occurrence so a broken extension stays visible.
 *
 * Registered first from instrumentation-node.ts: an extension loads during the
 * first request that touches the SDK, and by then no guard can be installed.
 */
export function ignoreAsyncHookFatalExit(proc: ExitTarget = process, options: AsyncHookFatalExitOptions = {}): void {
  const log = options.log ?? ((message: string) => console.warn(message));
  const stack = options.stack ?? (() => new Error().stack);
  const original = proc.exit as ExitTarget["exit"] & { [GUARDED]?: boolean };
  if (typeof original !== "function" || original[GUARDED]) return;

  let ignored = 0;
  const guarded = function (this: unknown, code?: number | string | null): unknown {
    const callSite = stack();
    if (isAsyncHookFatalExit(code, callSite)) {
      ignored += 1;
      if (ignored > MAX_IGNORED_EXITS) {
        log(
          `[pi-web] the async hooks raised another fatal exit (${ignored} so far) at ` +
            `${describeCallSite(callSite)}; letting Node exit.`,
        );
        return original.call(proc, code);
      }
      log(
        `[pi-web] kept the server alive after a fatal exit raised by Node's async hooks (${ignored} so far): ` +
          `an extension failed to load at ${describeCallSite(callSite)}. The SDK reports the failure next to the ` +
          `extensions that did load; remove or fix that package in ~/.pi/agent/settings.json.`,
      );
      return undefined;
    }
    return original.call(proc, code);
  };
  (guarded as unknown as { [GUARDED]: boolean })[GUARDED] = true;
  proc.exit = guarded;
}
