import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { moduleCache: false });
const { ignoreAsyncHookFatalExit, isAsyncHookFatalExit } = await jiti.import("./async-hook-fatal-exit.ts");

/** The frames Node adds when an async hook throws and it calls process.exit(1). */
const FATAL_STACK = [
  "Error",
  "    at process.exit (/app/lib/async-hook-fatal-exit.ts:90:20)",
  "    at fatalError (node:internal/async_hooks:175:11)",
  "    at emitHook (node:internal/async_hooks:248:5)",
  "    at promiseResolveHook (node:internal/async_hooks:373:3)",
  "    at ModuleJob.run (node:internal/modules/esm/module_job:430:25)",
  "    at async Function.import (/app/node_modules/jiti/dist/jiti.cjs:1:187718)",
  "    at async loadExtensionModule (/app/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js:507:20)",
].join("\n");

/** A stack from somewhere else: Next's own shutdown, or user code. */
const NEXT_SHUTDOWN_STACK = [
  "Error",
  "    at process.exit (/app/lib/async-hook-fatal-exit.ts:90:20)",
  "    at Server.<anonymous> (/app/node_modules/next/dist/server/lib/start-server.js:365:41)",
].join("\n");

const run = promisify(execFile);

/** A process-like target that records instead of exiting. */
function fakeProcess(stackFrom) {
  const calls = [];
  return {
    calls,
    proc: {
      exit(code) {
        calls.push(code);
        return undefined;
      },
    },
    stack: () => stackFrom,
  };
}

test("only code 1 raised from Node's async hook error path is the ignored exit", () => {
  assert.equal(isAsyncHookFatalExit(1, FATAL_STACK), true);
  // A real shutdown keeps its meaning, whatever the code.
  assert.equal(isAsyncHookFatalExit(0, FATAL_STACK), false);
  assert.equal(isAsyncHookFatalExit(143, FATAL_STACK), false);
  assert.equal(isAsyncHookFatalExit(undefined, FATAL_STACK), false);
  // Code 1 from anywhere else is a genuine failure and must exit.
  assert.equal(isAsyncHookFatalExit(1, NEXT_SHUTDOWN_STACK), false);
  assert.equal(isAsyncHookFatalExit(1, undefined), false);
});

test("the fatal exit an extension import raises is ignored and warned about once", () => {
  const { proc, calls } = fakeProcess(FATAL_STACK);
  const warnings = [];
  ignoreAsyncHookFatalExit(proc, { log: (message) => warnings.push(message), stack: () => FATAL_STACK });

  proc.exit(1);

  assert.deepEqual(calls, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /kept the server alive after a fatal exit raised by Node's async hooks/);
  assert.match(warnings[0], /loadExtensionModule/);
  // Node internals and the guard's own frames are not what the reader needs to see.
  assert.doesNotMatch(warnings[0], /node:internal\//);
  assert.doesNotMatch(warnings[0], /async-hook-fatal-exit|process\.guarded/);
});

test("a shutdown such as Next's own still reaches process.exit", () => {
  const { proc, calls } = fakeProcess(NEXT_SHUTDOWN_STACK);
  const warnings = [];
  ignoreAsyncHookFatalExit(proc, { log: (message) => warnings.push(message), stack: () => NEXT_SHUTDOWN_STACK });

  proc.exit(143);
  proc.exit(0);

  assert.deepEqual(calls, [143, 0]);
  assert.deepEqual(warnings, []);
});

test("the stack is read per call, so a shutdown after a fatal exit still exits", () => {
  let stack = FATAL_STACK;
  const { proc, calls } = fakeProcess(FATAL_STACK);
  ignoreAsyncHookFatalExit(proc, { log: () => {}, stack: () => stack });

  proc.exit(1);
  stack = NEXT_SHUTDOWN_STACK;
  proc.exit(1);

  assert.deepEqual(calls, [1]);
});

test("registering the guard twice wraps exit once", () => {
  const { proc, calls } = fakeProcess(FATAL_STACK);
  const warnings = [];
  const options = { log: (message) => warnings.push(message), stack: () => FATAL_STACK };
  ignoreAsyncHookFatalExit(proc, options);
  const wrapped = proc.exit;
  ignoreAsyncHookFatalExit(proc, options);

  assert.equal(proc.exit, wrapped);
  proc.exit(1);
  assert.deepEqual(calls, []);
  assert.equal(warnings.length, 1);
});

test("a hook that keeps throwing is left to end the process", () => {
  const { proc, calls } = fakeProcess(FATAL_STACK);
  const warnings = [];
  ignoreAsyncHookFatalExit(proc, { log: (message) => warnings.push(message), stack: () => FATAL_STACK });

  for (let attempt = 0; attempt < 3; attempt += 1) proc.exit(1);
  assert.deepEqual(calls, []);
  assert.equal(warnings.length, 3);

  proc.exit(1);
  assert.deepEqual(calls, [1]);
  assert.equal(warnings.length, 4);
  assert.match(warnings[3], /another fatal exit \(4 so far\)/);
  assert.match(warnings[3], /letting Node exit/);
});

test("a real throwing promise hook no longer kills the process", async () => {
  const guardUrl = new URL("./async-hook-fatal-exit.ts", import.meta.url).href;
  const child = `
    const { ignoreAsyncHookFatalExit } = await import(${JSON.stringify(guardUrl)});
    ignoreAsyncHookFatalExit(process, { log: (message) => console.log("WARNED", message.length > 0) });
    const { createHook } = await import("node:async_hooks");
    let armed = true;
    createHook({ promiseResolve() { if (!armed) return; armed = false; throw new Error("extension import failed"); } }).enable();
    Promise.resolve().then(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    console.log("STILL_ALIVE");
  `;
  const { stdout } = await run(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", child], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    timeout: 15_000,
  });

  assert.match(stdout, /WARNED true/);
  assert.match(stdout, /STILL_ALIVE/);
});

test("without the guard the same hook ends the process with code 1", async () => {
  const child = `
    const { createHook } = await import("node:async_hooks");
    let armed = true;
    createHook({ promiseResolve() { if (!armed) return; armed = false; throw new Error("extension import failed"); } }).enable();
    Promise.resolve().then(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    console.log("STILL_ALIVE");
  `;
  const error = await run(process.execPath, ["--input-type=module", "-e", child], { timeout: 15_000 }).then(
    () => null,
    (failure) => failure,
  );

  assert.notEqual(error, null);
  assert.equal(error.code, 1);
  assert.doesNotMatch(String(error.stdout ?? ""), /STILL_ALIVE/);
});
