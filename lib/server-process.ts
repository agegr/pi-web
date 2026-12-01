/**
 * Process-level guards for the Next.js server, registered first thing from
 * instrumentation-node.ts (#1856).
 */

/** Set by bin/pi-web.js on the server it starts, together with an IPC channel. */
export const LAUNCHER_IPC_ENV = "PI_WEB_LAUNCHER_IPC";

/** The launcher's own force-kill delay after it forwards SIGTERM (bin/process-lifecycle.js). */
export const LAUNCHER_GONE_EXIT_MS = 5_000;

interface ServerProcess {
  env: Record<string, string | undefined>;
  pid: number;
  connected?: boolean;
  send?: unknown;
  once(event: "disconnect", listener: () => void): unknown;
  kill(pid: number, signal: string): unknown;
  exit(code: number): unknown;
}

/**
 * The server bin/pi-web.js starts must not outlive it. The launcher forwards
 * SIGINT/SIGTERM and force-kills after 5 s, but a launcher that is killed or
 * crashes does neither, and the server ran on for days with nobody to stop it.
 * The OS closes the launcher's IPC channel however it ends, SIGKILL included,
 * so on 'disconnect' the server sends itself the SIGTERM the launcher would
 * have forwarded. Next's cleanup waits for every open connection without a
 * timeout, so the launcher's force-kill delay still bounds it. This matters on
 * POSIX: on Windows a child that is not detached already ends with its parent
 * (libuv's kill-on-close job object), and a SIGTERM there ends it at once, as
 * the launcher's own `child.kill()` does.
 *
 * `next dev`, and a plain `next start`, carry no marker and are left alone.
 */
export function exitWithLauncher(proc: ServerProcess = process, deadlineMs = LAUNCHER_GONE_EXIT_MS): void {
  if (proc.env[LAUNCHER_IPC_ENV] !== "1") return;
  // The marker is for this process alone, not for the shells and tools it starts.
  delete proc.env[LAUNCHER_IPC_ENV];
  if (typeof proc.send !== "function") return;

  const shutDown = () => {
    setTimeout(() => proc.exit(143), deadlineMs).unref();
    proc.kill(proc.pid, "SIGTERM");
  };
  // The launcher may already be gone by the time this hook runs.
  if (proc.connected) proc.once("disconnect", shutDown);
  else shutDown();
}

/**
 * Output with nowhere to go is dropped instead of raised. Once the reader of
 * the server's stdout or stderr is gone (a closed terminal, a launcher or GUI
 * app that quit), every write fails with EPIPE or EIO. Node's stdio streams
 * never stay destroyed, so after the first failure each failed write, from
 * `console.*` too, ends as an 'error' event nobody handles. Next logs that
 * uncaughtException with console.error, to the same dead stderr, which raises
 * the next one: a loop that held a core at 100%.
 */
export function ignoreClosedOutput(streams: NodeJS.EventEmitter[] = [process.stdout, process.stderr]): void {
  for (const stream of streams) stream.on("error", () => {});
}
