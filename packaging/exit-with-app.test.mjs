import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const preload = fileURLToPath(new URL("./exit-with-app.cjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "exit-with-app-"));
// Runs before exit-with-app.cjs and holds it back, so the app is surely gone
// by the time it looks.
const stall = join(dir, "stall.cjs");
writeFileSync(stall, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);\n");

const started = [];
after(() => {
  for (const pid of started) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForExit(pid, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
    if (!isAlive(pid)) return true;
  }
  return !isAlive(pid);
}

/**
 * Starts a stand-in for the app: a process that starts the server stand-in
 * (an idle node with the preload) the way the app does, reports its pid and
 * exits after `appLifeMs`.
 */
function startApp({ appLifeMs, passPid = true, stalled = false }) {
  const childArgs = [...(stalled ? ["-r", stall] : []), "-r", preload, "-e", "setInterval(() => {}, 1000)"];
  const app = `
    const { spawn } = require("node:child_process");
    const env = { ...process.env };
    if (${passPid}) env.PI_WEB_APP_PID = String(process.pid);
    // On Windows a Node parent takes a child that is not detached down with it, preload or not.
    const child = spawn(process.execPath, ${JSON.stringify(childArgs)}, { env, stdio: "ignore", detached: process.platform === "win32", windowsHide: true });
    process.stdout.write(String(child.pid) + "\\n");
    setTimeout(() => process.exit(0), ${appLifeMs});
  `;
  const proc = spawn(process.execPath, ["-e", app], { stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve) => {
    proc.stdout.once("data", (chunk) => {
      const pid = Number(String(chunk).trim());
      started.push(pid);
      resolve(pid);
    });
  });
}

test("the server keeps running while the app runs, and stops once it is gone", async () => {
  const pid = await startApp({ appLifeMs: 1_500 });
  await sleep(1_200);
  assert.equal(isAlive(pid), true, "stopped while the app still ran");
  assert.equal(await waitForExit(pid, 3_000), true, "still running after the app was gone");
});

test("an app gone before the preload ran still stops the server", async () => {
  const pid = await startApp({ appLifeMs: 0, stalled: true });
  assert.equal(await waitForExit(pid, 2_500), true, "a server outlived an app that quit at once");
});

test("without the app's pid (pi-web from npm) nothing is watched", async () => {
  const pid = await startApp({ appLifeMs: 0, passPid: false });
  await sleep(1_500);
  assert.equal(isAlive(pid), true);
});

test("gone means no longer the parent (macOS) or no longer running (Windows keeps a dead parent's pid)", () => {
  const { appGone } = createRequire(import.meta.url)("./exit-with-app.cjs");
  assert.equal(appGone(10, 10, () => true), false, "the app runs and is the parent");
  assert.equal(appGone(10, 1, () => true), true, "macOS: launchd took the orphan");
  assert.equal(appGone(10, 10, () => false), true, "Windows: the parent's pid names no process");
});
