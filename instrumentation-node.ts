import { configureHttpDispatcherFromSettings } from "@/lib/http-dispatcher";
import { closeAllAgentEventStreams } from "@/lib/agent-event-stream";
import { applyCodemodeWorkerDefault } from "@/lib/codemode-workers";
import { exitWithLauncher, ignoreClosedOutput } from "@/lib/server-process";
import { closeAllStreamHubs } from "@/lib/stream-hub";
import { closeAllPageStreams } from "@/lib/page-stream-registry";
import { endHtmlPreviews } from "@/lib/html-preview";
import { getPhoneAccess } from "@/lib/phone-access/runtime";
import { onWebPasswordChange } from "@/lib/web-password";

/** Long enough for the browser that changed the password to have its new cookie before its streams reconnect. */
const PASSWORD_CHANGE_GRACE_MS = 1_000;

export function registerNodeInstrumentation(): void {
  // Before anything else: a dead stdout or stderr must not become an
  // uncaughtException loop, and a server whose launcher is gone shuts down.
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
  const shutdownStreams = () => {
    closeAllAgentEventStreams();
    closeAllStreamHubs();
    closeAllPageStreams();
  };
  const shutdown = () => {
    shutdownStreams();
    getPhoneAccess().end();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // An open stream is not asked for the password again: with another one, whoever
  // watches has to come back through the sign-in.
  onWebPasswordChange("sign-in", () => {
    endHtmlPreviews();
    setTimeout(shutdownStreams, PASSWORD_CHANGE_GRACE_MS).unref();
  });

  // Not by itself under `next dev`: it would take phone access from the Pi Web
  // that the developer uses. The switch in its Settings still does.
  if (process.env.NODE_ENV === "production") void getPhoneAccess().resume().catch((error) => console.warn("[phone-access]", error));

  // Next evaluates a route's code on its first request, so the first
  // /api/sessions used to pay for importing the whole pi SDK, seconds on
  // Windows (#964). Start that import now, unawaited so register() stays fast:
  // the launcher opens the browser only once the first page is served, after
  // it (bin/browser-opener.js), and the routes reuse Node's cached module.
  // A failure is left for the routes' own import to report.
  import("@earendil-works/pi-coding-agent").catch(() => {});
}
