// The setup page and the life of easytier-core, with a stand-in for it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync(join(tmpdir(), "phone-access-"));
const running = [];
after(() => {
  for (const child of running) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const file = (name) => join(dir, name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Notes its pid and the configuration it was given, then says it reached the node.
writeFileSync(file("core"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const config = readFileSync(0, "utf8");
appendFileSync(${JSON.stringify(file("starts"))}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), config, et: process.env.ET_NO_TUN ?? null }) + "\\n");
const node = /uri = "(.*)"/.exec(config)[1];
console.log('new peer connection added conn_info=PeerConnInfo { dst_peer_id: 5, tunnel_info: Some(TunnelInfo { remote_addr: Some(Url { url: "' + node + '" }) }) }');
setInterval(() => {}, 1000);
`);
chmodSync(file("core"), 0o755);
const starts = () => (existsSync(file("starts")) ? readFileSync(file("starts"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  assert.fail(`not within 5 s: ${check}`);
}

test("the page sets a phone up, its token guards it, and easytier-core ends with it", { skip: process.platform === "win32" }, async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./main.mjs", import.meta.url))], {
    env: { ...process.env, ET_NO_TUN: "false", PI_WEB_PHONE_PORT: "30141", PI_WEB_PHONE_NETWORK: file("network.json"), PI_WEB_PHONE_LOG: file("log"),
      PI_WEB_PHONE_STRINGS: fileURLToPath(new URL("../locales/en.lproj/Localizable.strings", import.meta.url)), PI_WEB_PHONE_CORE: file("core") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  running.push(child);
  const line = await new Promise((resolve) => child.stdout.once("data", (data) => resolve(String(data).trim())));
  const url = /^setup (http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/)$/.exec(line)?.[1];
  assert.ok(url, line);
  const { origin, port } = new URL(url);

  const page = await fetch(url);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.match(html, /<svg /);
  assert.doesNotMatch(html, /phone\.(page|status)\./, "every text has a translation");
  await until(async () => (await (await fetch(`${url}status`)).json()).state === "waiting");
  const [first] = starts();
  assert.match(first.args.join(" "), /^-c - --rpc-portal 127\.0\.0\.1:[1-9]\d+$/);
  assert.equal(statSync(file("log")).mode & 0o777, 0o600);
  assert.equal(first.et, null, "no ET_* variable overrides the configuration");
  const secret = JSON.parse(readFileSync(file("network.json"), "utf8")).networkSecret;
  assert.ok(first.config.includes(secret));
  const phone = await (await fetch(`${url}pi-web-phone.toml`)).text();
  assert.ok(phone.includes(secret));

  // Without the token, from another name for this address, or from another page.
  assert.equal((await fetch(`${origin}/`)).status, 404);
  assert.equal((await fetch(`${origin}/${"a".repeat(32)}/pi-web-phone.toml`)).status, 404);
  const rebound = await new Promise((resolve) => request(url, { headers: { Host: `evil.example:${port}` } }, (r) => { r.resume(); resolve(r.statusCode); }).end());
  assert.equal(rebound, 404);
  const post = (action, body, from = origin) => fetch(url + action, { method: "POST", headers: { Origin: from }, body: JSON.stringify(body) });
  assert.equal((await post("key", {}, "http://evil.example")).status, 404);
  assert.equal((await post("nodes", { nodes: 'tcp://a:1"' })).status, 400);
  assert.equal(starts().length, 1);

  // Two changes at once: one new process, with the last network.
  assert.equal((await post("key", {})).status, 200);
  assert.equal((await post("nodes", { nodes: "tcp://node.example.com:11010" })).status, 200);
  await until(() => starts().length >= 2 && !isAlive(first.pid));
  await sleep(300);
  const alive = starts().filter(({ pid }) => isAlive(pid));
  assert.equal(alive.length, 1);
  assert.match(alive[0].config, /uri = "tcp:\/\/node\.example\.com:11010"/);
  assert.ok(!alive[0].config.includes(secret));

  // It comes back after a crash, and ends with this process.
  process.kill(alive[0].pid, "SIGKILL");
  await until(() => starts().at(-1).pid !== alive[0].pid);
  const last = starts().at(-1);
  child.kill("SIGTERM");
  await until(() => child.exitCode === 0 && !isAlive(last.pid));
});
