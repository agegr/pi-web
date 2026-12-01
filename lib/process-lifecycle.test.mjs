import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { ignoreClosedOutput, wireChildProcessLifecycle } from "../bin/process-lifecycle.js";

const lifecyclePath = fileURLToPath(new URL("../bin/process-lifecycle.js", import.meta.url));

function createProcesses() {
  const parent = new EventEmitter();
  const child = new EventEmitter();
  const forwardedSignals = [];
  const exitCodes = [];

  child.kill = (signal) => {
    forwardedSignals.push(signal);
    return true;
  };
  parent.exit = (code) => {
    exitCodes.push(code);
  };

  return { parent, child, forwardedSignals, exitCodes };
}

test("forwards the first shutdown signal and force-kills on repeated signals", () => {
  const { parent, child, forwardedSignals } = createProcesses();

  wireChildProcessLifecycle(child, parent);
  parent.emit("SIGTERM");
  parent.emit("SIGTERM");
  parent.emit("SIGINT");

  assert.deepEqual(forwardedSignals, ["SIGTERM", "SIGKILL", "SIGKILL"]);
  child.emit("exit", null, "SIGKILL");
});

test("propagates a child exit code and clears its shutdown wiring", async () => {
  const { parent, child, forwardedSignals, exitCodes } = createProcesses();
  const existingSigtermListener = () => {};
  parent.on("SIGTERM", existingSigtermListener);

  wireChildProcessLifecycle(child, parent, 10);
  assert.equal(parent.listenerCount("SIGINT"), 1);
  assert.equal(parent.listenerCount("SIGTERM"), 2);

  parent.emit("SIGTERM");
  child.emit("exit", 23, null);
  await delay(20);

  assert.deepEqual(exitCodes, [23]);
  assert.equal(parent.listenerCount("SIGINT"), 0);
  assert.deepEqual(parent.listeners("SIGTERM"), [existingSigtermListener]);

  parent.emit("SIGTERM");
  assert.deepEqual(forwardedSignals, ["SIGTERM"]);
});

test("force-kills the child when graceful shutdown times out", async () => {
  const { parent, child, forwardedSignals } = createProcesses();

  wireChildProcessLifecycle(child, parent, 10);
  parent.emit("SIGINT");
  assert.deepEqual(forwardedSignals, ["SIGINT"]);

  await delay(20);

  assert.deepEqual(forwardedSignals, ["SIGINT", "SIGKILL"]);
  child.emit("exit", null, "SIGKILL");
});

test("uses conventional exit statuses for known child signals", () => {
  for (const [signal, expectedExitCode] of [
    ["SIGTERM", 143],
    ["SIGKILL", 137],
  ]) {
    const { parent, child, exitCodes } = createProcesses();

    wireChildProcessLifecycle(child, parent, undefined, () => {});
    child.emit("exit", null, signal);

    assert.deepEqual(exitCodes, [expectedExitCode]);
  }
});

test("reports a spawn failure instead of crashing on an unhandled error event", () => {
  const { parent, child, exitCodes } = createProcesses();
  const logged = [];

  wireChildProcessLifecycle(child, parent, 10, (line) => logged.push(line));
  // Without a listener this event is fatal to the wrapper itself.
  child.emit("error", new Error("spawn node ENOENT"));

  assert.deepEqual(exitCodes, [1]);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /could not run the Next\.js process: spawn node ENOENT/);
  assert.equal(parent.listenerCount("SIGINT"), 0, "the signal wiring must be torn down");
});

test("names the reason when the child stops on its own", () => {
  for (const [code, signal, expectedReason, expectedExitCode] of [
    [null, "SIGKILL", "signal SIGKILL", 137],
    [1, null, "code 1", 1],
    [0, null, "code 0", 0],
  ]) {
    const { parent, child, exitCodes } = createProcesses();
    const logged = [];

    wireChildProcessLifecycle(child, parent, 10, (line) => logged.push(line));
    child.emit("exit", code, signal);

    assert.deepEqual(logged, [`[pi-web] Next.js exited unexpectedly (${expectedReason})`]);
    assert.deepEqual(exitCodes, [expectedExitCode]);
  }
});

test("keeps the shutdown fallback armed when signaling the child fails", async () => {
  const { parent, child, forwardedSignals, exitCodes } = createProcesses();
  const logged = [];

  child.pid = 123;
  child.kill = (signal) => {
    forwardedSignals.push(signal);
    if (signal === "SIGTERM") {
      child.emit("error", new Error("kill EPERM"));
      return false;
    }
    child.emit("exit", null, signal);
    return true;
  };

  wireChildProcessLifecycle(child, parent, 10, (line) => logged.push(line));
  parent.emit("SIGTERM");
  assert.deepEqual(exitCodes, []);

  await delay(20);

  assert.deepEqual(forwardedSignals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(logged, ["[pi-web] Next.js process error: kill EPERM"]);
  assert.deepEqual(exitCodes, [137]);
});

test("ignores errors on the launcher's own output instead of crashing on them", () => {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  ignoreClosedOutput([stdout, stderr]);
  // Without a listener an 'error' event throws.
  stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  stderr.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" }));
});

test("the launcher keeps running once the app that started it closes its output", async () => {
  // Exit code 0: the writes failed with EPIPE and the process lived on.
  const script = `
    const { ignoreClosedOutput } = require(${JSON.stringify(lifecyclePath)});
    if (process.env.GUARD === "1") ignoreClosedOutput();
    let failed = "";
    // A line relayed from Next.js, then the launcher's own messages.
    setTimeout(() => process.stdout.write("Ready\\n", (error) => { failed = error?.code ?? ""; }), 100);
    setTimeout(() => {
      console.log("relayed");
      console.error("warning");
      console.error("warning");
    }, 200);
    setTimeout(() => process.exit(failed === "EPIPE" ? 0 : 3), 400);
  `;
  const run = async (guard) => {
    const launcher = spawn(process.execPath, ["-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GUARD: guard ? "1" : "0" },
    });
    // The readers are gone, as when a GUI manager that captured the output quits.
    launcher.stdout.destroy();
    launcher.stderr.destroy();
    const [code] = await once(launcher, "exit");
    return code;
  };

  assert.equal(await run(false), 1, "unguarded, the first relayed line ends the launcher");
  assert.equal(await run(true), 0);
});

test("stays quiet for a shutdown the user asked for", async () => {
  const { parent, child, exitCodes } = createProcesses();
  const logged = [];

  wireChildProcessLifecycle(child, parent, 10, (line) => logged.push(line));
  parent.emit("SIGINT");
  child.emit("exit", null, "SIGINT");
  await delay(20);

  assert.deepEqual(logged, [], "ctrl+c is not an incident");
  assert.deepEqual(exitCodes, [130]);
});
