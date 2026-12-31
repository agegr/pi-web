// The setup page and the life of easytier-core, with a stand-in for it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { request as requestTls } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_NODES, newKey, parseNodes, phoneConfig } from "./network.mjs";
import { qrSvg } from "./page.mjs";

const dir = mkdtempSync(join(tmpdir(), "phone-access-"));
const running = [];
after(() => {
  for (const child of running) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const file = (name) => join(dir, name);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Notes its pid and the configuration it was given, then answers for its network: the first node and two phones.
writeFileSync(file("core"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const config = readFileSync(0, "utf8");
appendFileSync(${JSON.stringify(file("starts"))}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), config, et: process.env.ET_NO_TUN ?? null }) + "\\n");
const node = /uri = "([^"]*)"/.exec(config)[1];
import(${JSON.stringify(new URL("./peers.fake.mjs", import.meta.url).href)}).then(({ connection, listen, phone }) =>
  listen(Number(process.argv.at(-1).split(":")[1]), {
    peers: [[5, connection(node, 12_300)], [6, connection("udp://192.0.2.9:1", 4_000)]],
    get routes() { return require("node:fs").existsSync(${JSON.stringify(file("phones"))}) ? [phone(6, "10.177.1.2", "phone", 1, 6), phone(7, "10.177.170.2", "phone", 2, 5), phone(8, "10.177.170.1", "pi-web", 2, 5)] : []; },
  }));
`);
chmodSync(file("core"), 0o755);
const starts = () => (existsSync(file("starts")) ? readFileSync(file("starts"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) {
  for (let i = 0; i < 100; i++) { if (await check()) return; await sleep(50); }
  assert.fail(`not within 5 s: ${check}`);
}

test("the longest nodes the page takes still fit in its code", () => {
  const node = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.example:12345`;
  const nodes = parseNodes([1, 2, 3, 4].map((n) => node.replace("a", n)).join());
  assert.equal(nodes.length, 4);
  assert.match(qrSvg(phoneConfig({ ...newKey(), nodes }, "30141")), /^<svg /);
});

test("a computer's name in any script survives the code", () => {
  assert.notEqual(qrSvg("张"), qrSvg(String.fromCharCode("张".charCodeAt(0) & 0xff)));
});

test("the page sets a phone up, its token guards it, and easytier-core ends with it", { skip: process.platform === "win32" }, async () => {
  mkdirSync(file("logs"));
  const child = spawn(process.execPath, [fileURLToPath(new URL("./main.mjs", import.meta.url))], {
    env: { ...process.env, ET_NO_TUN: "false", PI_WEB_PHONE_PORT: "30141", PI_WEB_PHONE_NETWORK: file("kept/network.json"), PI_WEB_PHONE_LOG: file("logs/log"),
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
  assert.match(html, /"connected":"Connected phones: %@".*"via":"Relayed by %@"/, "for the page's script to fill in");
  await until(async () => (await (await fetch(`${url}status`)).json()).state === "waiting");
  assert.deepEqual((await (await fetch(`${url}status`)).json()).nodes.map(({ name, connected, ms }) => [name, connected, ms]),
    DEFAULT_NODES.map((node, index) => [node, index === 0, index === 0 ? 12 : null]));
  const [first] = starts();
  assert.match(first.args.join(" "), /^-c - --rpc-portal 127\.0\.0\.1:[1-9]\d+$/);
  assert.equal(statSync(file("logs/log")).mode & 0o777, 0o600);
  assert.equal(first.et, null, "no ET_* variable overrides the configuration");
  const secret = JSON.parse(readFileSync(file("kept/network.json"), "utf8")).networkSecret;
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

  // A change that cannot be saved changes nothing, on the page or below it.
  chmodSync(file("kept"), 0o500);
  assert.equal((await post("key", {})).status, 500);
  chmodSync(file("kept"), 0o700);
  assert.equal(await (await fetch(`${url}pi-web-phone.toml`)).text(), phone);
  assert.equal(starts().length, 1);

  // Two changes at once: one new process, with the last network.
  assert.equal((await post("key", {})).status, 200);
  assert.equal((await post("nodes", { nodes: "tcp://node.example.com:11010" })).status, 200);
  await until(() => starts().length >= 2 && !isAlive(first.pid));
  await sleep(300);
  const alive = starts().filter(({ pid }) => isAlive(pid));
  assert.equal(alive.length, 1);
  assert.match(alive[0].config, /uri = "tcp:\/\/node\.example\.com"/);
  assert.ok(!alive[0].config.includes(secret));

  // Phones show with the way they come; one of the Pi Web app says its name.
  writeFileSync(file("phones"), "");
  const { gatePort } = JSON.parse(readFileSync(file("kept/network.json"), "utf8"));
  const settings = await new Promise((resolve, reject) => requestTls({ host: "127.0.0.1", port: gatePort, path: "/settings", method: "POST", rejectUnauthorized: false, agent: false }, async (response) => {
    let text = "";
    for await (const chunk of response) text += chunk;
    resolve(JSON.parse(text));
  }).once("error", reject).end(JSON.stringify({ address: "10.177.1.2", name: "小米 14" })));
  assert.deepEqual(Object.keys(settings), ["name", "nodes", "flags"], "nothing secret: anyone on this computer can ask");
  assert.deepEqual(settings.nodes, ["tcp://node.example.com:11010"]);
  let status;
  await until(async () => (status = await (await fetch(`${url}status`)).json()).state === "connected");
  assert.deepEqual(status.phones, [
    { name: "小米 14", direct: true, ms: 4, via: null },
    { name: null, direct: false, ms: null, via: "tcp://node.example.com:11010" },
  ]);

  // A log that cannot be written stops nothing.
  rmSync(file("logs"), { recursive: true });

  // It comes back after a crash, and ends with this process.
  const { pid } = starts().at(-1);
  process.kill(pid, "SIGKILL");
  await until(() => starts().at(-1).pid !== pid);
  const last = starts().at(-1);
  child.kill("SIGTERM");
  await until(() => child.exitCode === 0 && !isAlive(last.pid));
});

test("what ends the helper at its start is told on stderr and in the log", { skip: process.platform === "win32" }, async () => {
  mkdirSync(file("logs"), { recursive: true });
  mkdirSync(file("a-folder"), { recursive: true });
  const child = spawn(process.execPath, [fileURLToPath(new URL("./main.mjs", import.meta.url))], {
    env: { ...process.env, PI_WEB_PHONE_PORT: "30141", PI_WEB_PHONE_NETWORK: file("a-folder"), PI_WEB_PHONE_LOG: file("logs/log"),
      PI_WEB_PHONE_STRINGS: fileURLToPath(new URL("../locales/en.lproj/Localizable.strings", import.meta.url)), PI_WEB_PHONE_CORE: file("core") },
    stdio: ["ignore", "ignore", "pipe"],
  });
  running.push(child);
  let told = "";
  for await (const chunk of child.stderr) told += chunk;
  assert.match(told, /^EISDIR.*\n$/);
  assert.match(readFileSync(file("logs/log"), "utf8"), /EISDIR/);
});

test("an error in the helper does not leave easytier-core running", { skip: process.platform === "win32" }, async () => {
  const before = starts().length;
  mkdirSync(file("logs"), { recursive: true });
  writeFileSync(file("fail.cjs"), 'process.on("SIGUSR2", () => { throw new Error("a bug"); });');
  const child = spawn(process.execPath, ["-r", file("fail.cjs"), fileURLToPath(new URL("./main.mjs", import.meta.url))], {
    env: { ...process.env, PI_WEB_PHONE_PORT: "30141", PI_WEB_PHONE_NETWORK: file("kept/network.json"), PI_WEB_PHONE_LOG: file("logs/log"),
      PI_WEB_PHONE_STRINGS: fileURLToPath(new URL("../locales/en.lproj/Localizable.strings", import.meta.url)), PI_WEB_PHONE_CORE: file("core") },
    stdio: "ignore",
  });
  running.push(child);
  await until(() => starts().length > before);
  child.kill("SIGUSR2");
  await until(() => child.exitCode === 1 && !isAlive(starts().at(-1).pid));
});
