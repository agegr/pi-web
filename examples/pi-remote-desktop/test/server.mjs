// Pi Web of this checkout on a port and a data folder of its own, with this extension and one
// session, `remote-desktop`: for try.mjs and for browser.mjs.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const extension = dirname(import.meta.dirname);
export const root = join(extension, "../..");

/** The newest file under `path`, by when it was last changed. */
function newest(path) {
  const stat = statSync(path);
  if (!stat.isDirectory()) return { path, time: stat.mtimeMs };
  let found = { path, time: 0 };
  for (const name of readdirSync(path)) {
    if (/\.test\.mjs$/.test(name)) continue;
    const one = newest(join(path, name));
    if (one.time > found.time) found = one;
  }
  return found;
}

/** Builds Pi Web where its code is newer than the build, or there is none. */
export function build() {
  const built = join(root, ".next/BUILD_ID");
  const time = existsSync(built) ? statSync(built).mtimeMs : 0;
  const source = ["app", "components", "hooks", "lib", "proxy.ts"].map((name) => newest(join(root, name))).sort((a, b) => b.time - a.time)[0];
  if (source.time < time) return;
  if (existsSync(join(root, ".next/dev/lock"))) throw new Error("A dev server runs in this checkout: a build would break it. End it first.");
  console.log(time === 0 ? "Building Pi Web…" : `Building Pi Web again: ${source.path} is newer than the build…`);
  if (spawnSync("npm", ["run", "build"], { cwd: root, stdio: "inherit" }).status !== 0) throw new Error("The build failed");
}

/** Starts the server on `port`, its data in `folder`. It answers once `ready` resolves. */
export function start({ folder, port, env = {}, stderr = "inherit" }) {
  const agent = join(folder, "agent");
  const project = join(folder, "project");
  const session = join(agent, "sessions/trial/2026-01-01T00-00-00-000Z_remote-desktop.jsonl");
  mkdirSync(dirname(session), { recursive: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(agent, "settings.json"), JSON.stringify({ packages: [extension] }));
  if (!existsSync(session)) {
    const timestamp = new Date().toISOString();
    const lines = [
      { type: "session", version: 3, id: "remote-desktop", timestamp, cwd: project },
      { type: "message", id: "first", parentId: null, timestamp, message: { role: "user", content: "/desktop", timestamp: Date.now() } },
    ];
    writeFileSync(session, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  }
  const child = spawn(process.execPath, [join(root, "bin/next-server.js"), "start", "-H", "127.0.0.1", "-p", String(port)], {
    cwd: root,
    stdio: ["ignore", "ignore", stderr],
    env: { ...process.env, PORT: String(port), PI_CODING_AGENT_DIR: agent, PI_WEB_PASSWORD: "", NEXT_TELEMETRY_DISABLED: "1", ...env },
  });
  const address = `http://127.0.0.1:${port}`;
  const isUp = () => fetch(address, { redirect: "manual", signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
  const ready = (async () => {
    for (let tries = 0; !(await isUp()); tries++) {
      if (tries === 60 || child.exitCode !== null || child.signalCode !== null) throw new Error("The server did not start");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  return { child, ready, page: `${address}/?session=remote-desktop` };
}
