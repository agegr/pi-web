import { configureHttpDispatcherFromSettings } from "@/lib/http-dispatcher";
import { closeAllAgentEventStreams } from "@/lib/agent-event-stream";
import { ignoreAsyncHookFatalExit } from "@/lib/async-hook-fatal-exit";
import { applyCodemodeWorkerDefault } from "@/lib/codemode-workers";
import { exitWithLauncher, ignoreClosedOutput } from "@/lib/server-process";

export function registerNodeInstrumentation(): void {
  // Before anything else: an extension that fails to import must not end the
  // server through Node's async hook error path (#1857), a dead stdout or
  // stderr must not become an uncaughtException loop, and a server whose
  // launcher is gone shuts down.
  ignoreAsyncHookFatalExit();
  ignoreClosedOutput();
  exitWithLauncher();

  // Before any session can run a codemode script (lib/codemode-workers.ts).
  applyCodemodeWorkerDefault();

  // The pi CLI applies settings' `httpIdleTimeoutMs` to the same undici
  // body/header timeouts, so a Web UI session gets the timeout the user
  // configured. Without it the built-in five minutes aborts a provider stream
  // that stays quiet for longer, which a CLI session tolerates.
  configureHttpDispatcherFromSettings();

  // In production Next 16 answers SIGINT/SIGTERM with server.close() and waits
  // for every connection to end, without a timeout. SSE streams only end when
  // the client disconnects, so close them here or the process never exits.
  const shutdownStreams = () => closeAllAgentEventStreams();
  process.on("SIGINT", shutdownStreams);
  process.on("SIGTERM", shutdownStreams);

  // Next evaluates a route's code on its first request, so the first
  // /api/sessions used to pay for importing the whole pi SDK, seconds on
  // Windows (#964). Start that import now, unawaited so register() stays fast:
  // the launcher opens the browser only once the first page is served, after
  // it (bin/browser-opener.js), and the routes reuse Node's cached module.
  // A failure is left for the routes' own import to report.
  import("@earendil-works/pi-coding-agent").catch(() => {});
}
