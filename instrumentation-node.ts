import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { configureHttpDispatcherFromSettings } from "@/lib/http-dispatcher";
import { closeAllAgentEventStreams } from "@/lib/agent-event-stream";
import { applyCodemodeWorkerDefault } from "@/lib/codemode-workers";
import { exitWithLauncher, ignoreClosedOutput } from "@/lib/server-process";

const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent";

/**
 * Pi runs in-process in this server, so `process.argv[1]` is the Next.js
 * binary, not the Pi CLI. Extensions that spawn Pi as a subprocess cannot
 * discover the CLI from argv, and hosts that guess from `argv[1]` spawn the
 * Next.js binary instead (for example pi-ralph-loop dies on iteration 1 with
 * "error: unknown option '--mode'"). Export the CLI entry of the exact Pi
 * build this server embeds so extensions can spawn the same version. The
 * package is ESM-only and its `exports` map hides the bin path, so locate the
 * package by walking up from the entry script like Node module resolution.
 * Best effort: sessions run fine without it, and extensions keep their own
 * fallbacks.
 */
function exposeBundledPiCli(): void {
  if (process.env.PI_WEB_PI_CLI) return;
  const entryScript = process.argv[1];
  if (!entryScript) return;
  let dir = dirname(entryScript);
  for (let i = 0; i < 8; i++) {
    const pkgDir = join(dir, "node_modules", PI_PACKAGE_NAME);
    const pkgPath = join(pkgDir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
          bin?: string | Record<string, string>;
        };
        const binSpec = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.pi;
        if (binSpec) {
          const cli = join(pkgDir, binSpec);
          if (existsSync(cli)) {
            process.env.PI_WEB_PI_CLI = cli;
            return;
          }
        }
      } catch {
        // Unreadable package.json: keep walking up.
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return;
    dir = parent;
  }
}

export function registerNodeInstrumentation(): void {
  // Before anything else: a dead stdout or stderr must not become an
  // uncaughtException loop, and a server whose launcher is gone shuts down.
  ignoreClosedOutput();
  exitWithLauncher();

  // Before any session or extension can resolve a Pi CLI to spawn.
  exposeBundledPiCli();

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
