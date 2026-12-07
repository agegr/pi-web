import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { createTerminal, getTerminalCwd, hasTerminal, killTerminal, shellEnvironment, subscribeTerminal, terminalChecks, terminalShell, TERMINAL_RECONNECT_MS } = await jiti.import("./terminal-manager.ts");
const { GET } = await jiti.import("../app/api/terminal/[id]/events/route.ts");
// The vm harnesses below run the whole module where a test needs module-wide fakes: a node-pty that
// fails to load or records its kills, Windows as the platform, the timers and the clock. They
// require() terminal-manager's imports; the SDK is ESM-only, so they get this stub.
const piSdkStub = { getPowerShellConfig() { throw new Error("No PowerShell executable found."); } };
/** Lets an expiry that is waiting for its process check finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("native module load failures are deferred until creation and include repair instructions", async () => {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  runInNewContext(outputText, { exports, process, require(id) {
    if (id === "node-pty") throw new Error("Cannot find module pty.node");
    if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
    return id === "./paths" ? paths : require(id);
  } });
  assert.equal(exports.hasTerminal("missing"), false);
  assert.throws(() => exports.createTerminal(process.cwd(), 80, 24), (error) => {
    assert.match(error.message, /native terminal module/);
    assert.match(error.message, /npm rebuild node-pty --build-from-source --ignore-scripts=false --foreground-scripts/);
    assert.match(error.message, /Cannot find module pty.node/);
    return true;
  });
});

test("shell environment defaults to UTF-8 locale when the host has none", () => {
  const envWithoutLocale = Object.fromEntries(Object.entries(process.env).filter(([k]) => !["LANG", "LC_ALL", "LC_CTYPE"].includes(k)));
  assert.equal(shellEnvironment(envWithoutLocale, process.platform).LANG, "C.UTF-8");
});

test("shell environment preserves a case-insensitive Windows locale", () => {
  const rawEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["lang", "lc_all", "lc_ctype"].includes(key.toLowerCase())));
  rawEnv.lang = "zh_CN.UTF-8";
  const envWithLocale = new Proxy(rawEnv, {
    get(target, key) {
      if (typeof key !== "string") return Reflect.get(target, key);
      const match = Object.keys(target).find((candidate) => candidate.toLowerCase() === key.toLowerCase());
      return match ? target[match] : undefined;
    },
  });
  const env = shellEnvironment(envWithLocale, process.platform);
  assert.equal(env.lang, "zh_CN.UTF-8");
  assert.equal("LANG" in env, false);
});

test("Windows terminals close without a signal or a SIGKILL fallback (#1560)", async () => {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const killCalls = [];
  // node-pty's WindowsTerminal throws "Signals not supported on windows." for any signal.
  const makePty = () => ({ onData() {}, onExit() {}, write() {}, resize() {}, kill(...args) { if (args[0]) throw new Error("Signals not supported on windows."); killCalls.push(args); } });
  const fakeRequire = (id) => {
    if (id === "node-pty") return { spawn: () => makePty() };
    if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
    if (id === "./paths") return paths;
    return require(id);
  };
  const timers = [];
  const fakeSetTimeout = (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; };
  const exports = {};
  runInNewContext(outputText, { exports, process: { ...process, env: { ComSpec: "cmd.exe" }, once() {}, platform: "win32" }, require: fakeRequire, setTimeout: fakeSetTimeout, clearTimeout() {}, console });
  const forced = exports.createTerminal(process.cwd(), 80, 24);
  const plain = exports.createTerminal(process.cwd(), 80, 24);
  timers.length = 0;
  assert.equal(exports.killTerminal(forced, true), true);
  assert.equal(exports.killTerminal(plain), true);
  assert.deepEqual(killCalls, [[], []]);
  assert.equal(timers.length, 0);
});

test("shell environment omits the web login password", () => {
  const env = { ...process.env, PI_WEB_PASSWORD: "web-login-password", PI_USER_SETTING: "preserved" };
  const shellEnv = shellEnvironment(env, process.platform);
  assert.equal("PI_WEB_PASSWORD" in shellEnv, false);
  assert.equal(shellEnv.PI_USER_SETTING, "preserved");
});

/** The file and args a new terminal starts, on a given platform, with pi's PowerShell resolution faked. */
function spawnedShell({ platform, env, powerShell }) {
  let powerShellLookups = 0;
  const shell = terminalShell(platform, env, () => {
    powerShellLookups++;
    if (!powerShell) throw new Error("No PowerShell executable found.");
    return { shell: powerShell, args: ["-NoProfile", "-Command"] };
  });
  return { ...shell, powerShellLookups };
}

test("a Windows terminal starts PowerShell as pi resolves it, then ComSpec, then cmd.exe", () => {
  const comSpec = "C:\\Windows\\system32\\cmd.exe";
  // pi's getPowerShellConfig() prefers PowerShell 7 and returns where's WindowsApps alias as is.
  const pwsh = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe";
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: { ComSpec: comSpec }, powerShell: pwsh }),
    { file: pwsh, args: [], powerShellLookups: 1 },
    "interactive: none of the powershell tool's -Command arguments",
  );
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: { ComSpec: comSpec }, powerShell: null }),
    { file: comSpec, args: [], powerShellLookups: 1 },
  );
  assert.deepEqual(
    spawnedShell({ platform: "win32", env: {}, powerShell: null }),
    { file: "cmd.exe", args: [], powerShellLookups: 1 },
  );
});

test("a non-Windows terminal starts $SHELL as a login shell and never looks for PowerShell", () => {
  assert.deepEqual(
    spawnedShell({ platform: "linux", env: { SHELL: "/usr/bin/zsh" }, powerShell: "pwsh" }),
    { file: "/usr/bin/zsh", args: ["-l"], powerShellLookups: 0 },
  );
  assert.deepEqual(
    spawnedShell({ platform: "darwin", env: {}, powerShell: "pwsh" }),
    { file: "/bin/sh", args: ["-l"], powerShellLookups: 0 },
  );
});

test("native PTY starts after install and repeated creation reuses the same workspace process", (t) => {
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id));
  const record = globalThis.__piWebTerminals.get(id);
  assert.ok(record.pty.pid > 0);
  assert.equal(getTerminalCwd(id), process.cwd());
  assert.equal(createTerminal(process.cwd(), 100, 30, id), id);
  assert.strictEqual(globalThis.__piWebTerminals.get(id), record);
  assert.throws(() => createTerminal(process.cwd() + "/other", 80, 24, id), /different workspace/);
  assert.ok(record.cleanupTimer, "unclaimed creations have a lease");
});

test("connected terminals outlive the grace period; only the last disconnect starts expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // A shell just started may still be running its profile's commands.
  t.mock.method(terminalChecks, "hasRunningProcesses", async () => false);
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id));
  const first = subscribeTerminal(id, () => {});
  const second = subscribeTerminal(id, () => {});
  first.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS * 2);
  assert.ok(hasTerminal(id));
  second.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS - 1);
  assert.ok(hasTerminal(id));
  const resumed = subscribeTerminal(id, () => {});
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  assert.ok(hasTerminal(id));
  resumed.unsubscribe();
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  await settle();
  assert.equal(hasTerminal(id), false);
});

test("unclaimed creations expire without requiring a browser cleanup request", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(terminalChecks, "hasRunningProcesses", async () => false);
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id));
  t.mock.timers.tick(TERMINAL_RECONNECT_MS);
  await settle();
  assert.equal(hasTerminal(id), false);
});

test("SSE resumes from Last-Event-ID and cancellation releases the connection lease", async (t) => {
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id));
  const record = globalThis.__piWebTerminals.get(id);
  record.backlog = "old\r\nnew\r\n";
  record.offset = record.backlog.length;
  const request = new Request("http://localhost/events?after=0", { headers: { "Last-Event-ID": "5" } });
  const response = await GET(request, { params: Promise.resolve({ id }) });
  const reader = response.body.getReader();
  await reader.read();
  const replay = new TextDecoder().decode((await reader.read()).value);
  assert.match(replay, /id: 10\n/);
  assert.deepEqual(JSON.parse(replay.split("data: ")[1]), { type: "output", data: "new\r\n", offset: 10, reset: false });
  await reader.cancel();
  assert.equal(record.listeners.size, 0);
  assert.ok(record.cleanupTimer);
});

test("expired output cursors reset bounded history, while explicit close ends connected streams", async (t) => {
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id));
  const record = globalThis.__piWebTerminals.get(id);
  record.backlog = "tail";
  record.offset = 100;
  const subscription = subscribeTerminal(id, () => {}, 10);
  assert.deepEqual(subscription.output, { type: "output", data: "tail", offset: 100, reset: true });
  subscription.unsubscribe();
  const response = await GET(new Request("http://localhost/events"), { params: Promise.resolve({ id }) });
  const reader = response.body.getReader();
  await reader.read();
  await reader.read();
  killTerminal(id);
  assert.match(new TextDecoder().decode((await reader.read()).value), /"type":"closed"/);
  assert.equal((await reader.read()).done, true);
  assert.equal(record.listeners.size, 0);
  assert.equal(hasTerminal(id), false);
});

/** terminal-manager.ts in a context of its own, with a fake node-pty and the timers and clock the test drives. */
async function sandboxedTerminalManager({ platform = process.platform, modules = {} } = {}) {
  const require = createRequire(import.meta.url);
  const paths = await jiti.import("./paths.ts");
  const source = readFileSync(new URL("./terminal-manager.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const clock = { now: 1_000 };
  const timers = new Set();
  const processHandlers = [];
  const exits = [];
  const kills = [];
  const fakePty = () => ({ pid: 4242, onData() {}, onExit(handler) { exits.push(handler); }, write() {}, resize() {}, kill(signal) { kills.push(signal); } });
  const sandbox = {
    exports: {},
    process: { ...process, env: process.env, platform, once: (event) => processHandlers.push(event) },
    require(id) {
      if (id === "node-pty") return { spawn: fakePty };
      if (id === "@earendil-works/pi-coding-agent") return piSdkStub;
      if (modules[id]) return modules[id];
      return id === "./paths" ? paths : require(id);
    },
    setTimeout: (callback, ms) => {
      const timer = { callback, ms, unref() {} };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
    Date: { now: () => clock.now },
    console,
  };
  runInNewContext(outputText, sandbox);
  // Copied out of the sandbox's realm, so deepEqual compares plain objects.
  const stats = (now) => ({ ...sandbox.exports.getTerminalStats(now) });
  return { exports: sandbox.exports, sandbox, stats, clock, timers, processHandlers, exits, kills };
}

test("terminal stats read a missing registry as empty without creating it or its process handlers", async () => {
  const { sandbox, stats, processHandlers } = await sandboxedTerminalManager();
  assert.deepEqual(stats(), { count: 0, listeners: 0, detached: 0, exited: 0, nextCleanupAt: null });
  assert.equal(sandbox.__piWebTerminals, undefined);
  assert.deepEqual(processHandlers, []);
});

test("terminal stats follow the cleanup deadline, which a reattached stream clears, and touch no timer", async () => {
  const { exports, sandbox, stats, clock, timers, exits } = await sandboxedTerminalManager();
  const id = exports.createTerminal(process.cwd(), 80, 24);
  const record = sandbox.__piWebTerminals.get(id);
  assert.deepEqual(stats(), { count: 1, listeners: 0, detached: 1, exited: 0, nextCleanupAt: 1_000 + TERMINAL_RECONNECT_MS });
  const [unclaimed] = timers;
  assert.deepEqual([...timers], [unclaimed], "reading armed nothing");

  clock.now = 5_000;
  const first = exports.subscribeTerminal(id, () => {});
  assert.equal(record.cleanupAt, null);
  assert.equal(timers.size, 0);
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 0, nextCleanupAt: null });
  first.unsubscribe();
  assert.equal(stats().nextCleanupAt, 5_000 + TERMINAL_RECONNECT_MS);

  clock.now = 6_000;
  const second = exports.subscribeTerminal(id, () => {});
  assert.equal(stats().nextCleanupAt, null, "a reattach cancels the cleanup");
  exits[0]({ exitCode: 0 });
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 1, nextCleanupAt: null });
  second.unsubscribe();
  assert.equal(stats().nextCleanupAt, 6_000 + TERMINAL_RECONNECT_MS);
  // An overdue deadline reads as now: the timer fires on the next turn of the loop.
  assert.equal(stats(6_000 + TERMINAL_RECONNECT_MS + 500).nextCleanupAt, 6_000 + TERMINAL_RECONNECT_MS + 500);

  // A record created before a hot reload has no cleanupAt.
  sandbox.__piWebTerminals.set("older", { listeners: new Set([() => {}]), exited: false, exitCode: null, cleanupTimer: null });
  assert.deepEqual(stats(), { count: 2, listeners: 1, detached: 1, exited: 1, nextCleanupAt: 6_000 + TERMINAL_RECONNECT_MS });
  assert.equal(timers.size, 1);

  exports.killTerminal(id);
  assert.equal(record.cleanupAt, null);
  assert.deepEqual(stats(), { count: 1, listeners: 1, detached: 0, exited: 0, nextCleanupAt: null });
});

/** Moves the sandbox's clock to its one armed timer, runs it, and lets the expiry finish. */
async function runCleanupTimer({ clock, timers }) {
  assert.equal(timers.size, 1);
  const [timer] = timers;
  timers.delete(timer);
  clock.now += timer.ms;
  timer.callback();
  await settle();
}

test("a terminal with no stream is kept while a program runs in it, and closed once nothing does", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, stats, clock } = manager;
  let running = true;
  const checked = [];
  exports.terminalChecks.hasRunningProcesses = async (pid) => { checked.push(pid); return running; };
  const id = exports.createTerminal(process.cwd(), 80, 24);
  exports.subscribeTerminal(id, () => {}).unsubscribe();
  for (let check = 0; check < 30; check += 1) await runCleanupTimer(manager);
  assert.ok(exports.hasTerminal(id), "kept for an hour");
  assert.equal(checked.length, 30);
  assert.equal(checked[0], 4242, "the shell's process is checked");
  assert.equal(stats().nextCleanupAt, clock.now + TERMINAL_RECONNECT_MS, "looked at again after the same time");
  running = false;
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
  assert.deepEqual(manager.kills, [undefined], "closed as an expiry always was, with SIGHUP first");
});

test("a stream that comes back while the check runs keeps the terminal and its fresh state", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, timers, clock } = manager;
  let answer;
  exports.terminalChecks.hasRunningProcesses = () => new Promise((resolve) => { answer = resolve; });
  const id = exports.createTerminal(process.cwd(), 80, 24);
  const [timer] = timers;
  timers.delete(timer);
  clock.now += timer.ms;
  timer.callback();
  const subscription = exports.subscribeTerminal(id, () => {});
  answer(false);
  await settle();
  assert.ok(exports.hasTerminal(id), "not closed under the returning page");
  assert.equal(timers.size, 0, "no expiry while a stream is attached");
  subscription.unsubscribe();
  assert.equal(timers.size, 1, "the next disconnect starts a fresh grace period");
});

test("a terminal whose shell has exited is closed without looking for programs", async () => {
  const manager = await sandboxedTerminalManager();
  const { exports, exits } = manager;
  let checks = 0;
  exports.terminalChecks.hasRunningProcesses = async () => { checks += 1; return true; };
  const id = exports.createTerminal(process.cwd(), 80, 24);
  exits[0]({ exitCode: 0 });
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
  assert.equal(checks, 0);
});

test("on Windows a terminal with no stream is closed after the grace period, as before", async () => {
  const manager = await sandboxedTerminalManager({ platform: "win32" });
  const { exports } = manager;
  assert.equal(await exports.terminalChecks.hasRunningProcesses(process.pid), false, "no process list is read");
  const id = exports.createTerminal(process.cwd(), 80, 24);
  await runCleanupTimer(manager);
  assert.equal(exports.hasTerminal(id), false);
});

test("a real shell counts as busy only while a program it started runs", async (t) => {
  if (process.platform === "win32") return t.skip("Windows has no process check");
  const id = createTerminal(process.cwd(), 80, 24);
  t.after(() => killTerminal(id, true));
  const { pty } = globalThis.__piWebTerminals.get(id);
  let output = "";
  const stream = subscribeTerminal(id, (event) => { if (event.type === "output") output += event.data; });
  t.after(() => stream.unsubscribe());
  const pause = () => new Promise((resolve) => setTimeout(resolve, 100));
  // A login shell runs its profile first, which may start programs of its own (it does on GitHub's
  // runners). The shell reads this line only once the profile is done; the arithmetic keeps the
  // echoed command line from matching.
  pty.write("echo READY_$((40 + 2))\r");
  for (let tries = 0; tries < 100 && !output.includes("READY_42"); tries += 1) await pause();
  assert.match(output, /READY_42/, "the shell started");
  // The answer it waited for, seen three times in a row, so a program starting or ending just then
  // is not mistaken for the shell's state.
  const until = async (wanted) => {
    let seen = 0;
    for (let tries = 0; tries < 100 && seen < 3; tries += 1) {
      seen = await terminalChecks.hasRunningProcesses(pty.pid) === wanted ? seen + 1 : 0;
      if (seen < 3) await pause();
    }
    return seen === 3 ? wanted : !wanted;
  };
  assert.equal(await until(false), false, "an idle prompt");
  pty.write("sleep 30\r");
  assert.equal(await until(true), true, "a command in the foreground");
  pty.write("\x03");
  assert.equal(await until(false), false, "after Ctrl+C");
  pty.write("sleep 30 &\r");
  assert.equal(await until(true), true, "a background job");
  pty.write("kill %1\r");
  assert.equal(await until(false), false, "after the job ended");
});

test("without /proc (macOS) the check asks pgrep for the shell's children", async (t) => {
  if (process.platform === "win32") return t.skip("Windows has no process check");
  const noProc = { readFile: async () => { throw Object.assign(new Error("no /proc"), { code: "ENOENT" }); } };
  const { exports } = await sandboxedTerminalManager({ modules: { "fs/promises": noProc } });
  const child = spawn("sleep", ["30"]);
  t.after(() => child.kill());
  await once(child, "spawn");
  assert.equal(await exports.terminalChecks.hasRunningProcesses(process.pid), true, "a process with a child");
  assert.equal(await exports.terminalChecks.hasRunningProcesses(child.pid), false, "a process with none");
});
