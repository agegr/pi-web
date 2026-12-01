import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { exitWithLauncher, ignoreClosedOutput, LAUNCHER_IPC_ENV } from "./server-process.ts";

const serverProcessUrl = new URL("./server-process.ts", import.meta.url).href;

function fakeProcess({ env = { [LAUNCHER_IPC_ENV]: "1" }, connected = true, ipc = true } = {}) {
  const proc = new EventEmitter();
  Object.assign(proc, { env, pid: 4242, connected, signals: [], exits: [] });
  if (ipc) proc.send = () => true;
  proc.kill = (pid, signal) => proc.signals.push([pid, signal]);
  proc.exit = (code) => proc.exits.push(code);
  return proc;
}

// A stand-in for the Next.js server, an ES module that can import the guards.
function serverArgs(body) {
  const script = `import { exitWithLauncher, ignoreClosedOutput } from ${JSON.stringify(serverProcessUrl)};\n${body}`;
  return ["--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script];
}

function spawnServer(body, options) {
  return spawn(process.execPath, serverArgs(body), options);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

test("a server the launcher started sends itself SIGTERM once the launcher is gone, and exits if that hangs", async () => {
  const proc = fakeProcess();

  exitWithLauncher(proc, 10);
  assert.equal(proc.env[LAUNCHER_IPC_ENV], undefined, "the shells and tools the server starts must not inherit the marker");
  assert.deepEqual(proc.signals, []);

  proc.emit("disconnect");
  assert.deepEqual(proc.signals, [[4242, "SIGTERM"]], "the launcher's own shutdown path");
  assert.deepEqual(proc.exits, []);

  await delay(30);
  assert.deepEqual(proc.exits, [143], "a cleanup still waiting on a connection is cut off");
});

test("a launcher already gone when the hook runs shuts the server down at once", async () => {
  const proc = fakeProcess({ connected: false });

  exitWithLauncher(proc, 10);
  assert.deepEqual(proc.signals, [[4242, "SIGTERM"]]);

  await delay(30);
  assert.deepEqual(proc.exits, [143]);
});

test("a server the launcher did not start is left alone", () => {
  // next dev's server is a worker with an IPC channel to the next CLI, but no marker.
  const dev = fakeProcess({ env: {} });
  exitWithLauncher(dev, 10);
  assert.equal(dev.listenerCount("disconnect"), 0);
  dev.emit("disconnect");
  assert.deepEqual(dev.signals, []);

  // The marker without a channel was not set by the launcher.
  const noChannel = fakeProcess({ ipc: false, connected: false });
  exitWithLauncher(noChannel, 10);
  assert.deepEqual(noChannel.signals, []);
  assert.equal(noChannel.env[LAUNCHER_IPC_ENV], undefined);
});

test("the server ends when its launcher is SIGKILLed, even with its cleanup stuck", { timeout: 15_000 }, async (t) => {
  // The launcher: starts the server as bin/pi-web.js does and prints its pid once the guard is in place.
  const launcherScript = `
    const { spawn } = require("node:child_process");
    const server = spawn(process.execPath, JSON.parse(process.env.SERVER_ARGS), {
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: { ...process.env, ${LAUNCHER_IPC_ENV}: "1" },
    });
    server.once("message", () => console.log(server.pid));
  `;
  // The server: a SIGTERM handler that never finishes, like Next's cleanup waiting on an open connection.
  const serverArgsJson = JSON.stringify(serverArgs(`
    process.on("SIGTERM", () => {});
    exitWithLauncher(process, 200);
    setInterval(() => {}, 1_000);
    process.send("ready");
  `));
  const launcher = spawn(process.execPath, ["-e", launcherScript], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, SERVER_ARGS: serverArgsJson },
  });
  let serverPid;
  t.after(() => {
    launcher.kill("SIGKILL");
    if (serverPid && isAlive(serverPid)) process.kill(serverPid, "SIGKILL");
  });

  const [line] = await once(launcher.stdout, "data");
  serverPid = Number(String(line).trim());
  assert.ok(serverPid > 0 && isAlive(serverPid));

  launcher.kill("SIGKILL");
  const deadline = Date.now() + 5_000;
  while (isAlive(serverPid) && Date.now() < deadline) await delay(50);
  assert.equal(isAlive(serverPid), false, "an orphaned server must not run on");
});

test("the server shuts down through SIGTERM, not the deadline, when its cleanup ends", { timeout: 15_000 }, async (t) => {
  const server = spawnServer(`
    exitWithLauncher(process, 30_000);
    setInterval(() => {}, 1_000);
    process.send("ready");
  `, { stdio: ["ignore", "ignore", "ignore", "ipc"], env: { ...process.env, [LAUNCHER_IPC_ENV]: "1" } });
  t.after(() => server.kill("SIGKILL"));
  await once(server, "message");

  // The launcher's end of the channel closes, as when it exits.
  server.disconnect();
  const [code, signal] = await once(server, "exit");

  if (process.platform === "win32") assert.notEqual(code, 143);
  else assert.equal(signal, "SIGTERM");
});

test("ignores errors on the server's own output instead of raising them", () => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  ignoreClosedOutput([stdout, stderr]);
  // Without a listener an 'error' event throws.
  stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  stderr.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" }));
});

test("a closed stdout and stderr do not turn Next's uncaughtException logging into a loop", { timeout: 15_000 }, async (t) => {
  // Next logs every uncaughtException with console.error (router-server.js).
  const server = spawnServer(`
    ignoreClosedOutput();
    let uncaught = 0;
    process.on("uncaughtException", (error) => {
      uncaught++;
      console.error("uncaughtException: ", error);
    });
    let failed = "";
    // Separate turns of the event loop: within one, console's own guard hides the failures.
    setTimeout(() => process.stdout.write("write\\n", (error) => { failed = error?.code ?? ""; }), 100);
    setTimeout(() => console.log("log"), 200);
    setTimeout(() => console.error("error"), 300);
    setTimeout(() => process.send({ uncaught, failed }, () => process.exit(0)), 500);
  `, { stdio: ["ignore", "pipe", "pipe", "ipc"] });
  t.after(() => server.kill("SIGKILL"));
  // The reader is gone, as when the launcher or the app that started it quit.
  server.stdout.destroy();
  server.stderr.destroy();

  const [report] = await once(server, "message");
  assert.deepEqual(report, { uncaught: 0, failed: "EPIPE" });
});
