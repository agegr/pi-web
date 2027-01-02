// The life of phone access in a server, with a stand-in for easytier-core.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as requestTls } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { zip } from "./zip.fake.mjs";

const dir = mkdtempSync(join(tmpdir(), "phone-access-"));
const file = (name) => join(dir, name);
Object.assign(process.env, { PI_CODING_AGENT_DIR: dir, PI_WEB_EASYTIER: file("easytier-core"), PORT: "30141", ET_NO_TUN: "false" });
delete process.env.PI_WEB_PASSWORD;
delete process.env.PI_WEB_HOSTNAME;

const jiti = createJiti(import.meta.url);
const { PhoneAccess } = await jiti.import("./runtime.ts");
const { EASYTIER_BUILDS, EASYTIER_VERSION } = await jiti.import("./easytier.ts");
const { DEFAULT_NODES, newKey, parseNodes, phoneConfig } = await jiti.import("./network.ts");
const { qrCode } = await jiti.import("./qr.ts");
const { isValidWebSessionToken } = await jiti.import("../web-auth.ts");
const { removeWebPassword, saveWebPassword } = await jiti.import("../web-password.ts");

const posix = { skip: process.platform === "win32" };
const key = file("pi-web-phone-access.json");
const password = "correct horse";
const made = [];
const children = [];
// Nothing here is called "next", which is how a server of another process is told.
const phoneAccess = (options) => {
  const phone = new PhoneAccess({ isServer: () => true, lookMs: 200, ...options });
  made.push(phone);
  return phone;
};
after(() => {
  for (const phone of made) phone.end();
  for (const child of children) child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Notes its pid and the configuration it was given, then answers for its network: the first node and two phones.
writeFileSync(file("easytier-core"), `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const config = readFileSync(0, "utf8");
appendFileSync(${JSON.stringify(file("starts"))}, JSON.stringify({ pid: process.pid, args: process.argv.slice(2), config, et: process.env.ET_NO_TUN ?? null }) + "\\n");
if (existsSync(${JSON.stringify(file("broken"))})) { console.error("no luck"); process.exit(3); }
const node = /uri = "([^"]*)"/.exec(config)[1];
import(${JSON.stringify(new URL("./peers.fake.mjs", import.meta.url).href)}).then(({ connection, listen, phone }) =>
  listen(Number(process.argv.at(-1).split(":")[1]), {
    peers: [[5, connection(node, 12_300)], [6, connection("udp://192.0.2.9:1", 4_000)]],
    get routes() { return existsSync(${JSON.stringify(file("phones"))}) ? [phone(6, "10.177.1.2", "phone", 1, 6), phone(7, "10.177.170.2", "phone", 2, 5), phone(8, "10.177.170.1", "pi-web", 2, 5)] : []; },
  }));
`);
chmodSync(file("easytier-core"), 0o755);
const starts = () => (existsSync(file("starts")) ? readFileSync(file("starts"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) {
  for (let i = 0; i < 200; i++) { if (await check()) return; await sleep(50); }
  assert.fail(`not within 10 s: ${check}`);
}
const post = (path, body) => new Promise((resolve, reject) => {
  const { gatePort } = JSON.parse(readFileSync(key, "utf8"));
  requestTls({ host: "127.0.0.1", port: gatePort, path, method: "POST", rejectUnauthorized: false, agent: false }, async (response) => {
    let text = "";
    for await (const chunk of response) text += chunk;
    resolve(JSON.parse(text));
  }).once("error", reject).end(JSON.stringify(body));
});

test("the longest nodes Settings takes still fit in a code", () => {
  const node = `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.example:12345`;
  const nodes = parseNodes([1, 2, 3, 4].map((n) => node.replace("a", n)).join());
  assert.equal(nodes.length, 4);
  assert.match(qrCode(phoneConfig({ ...newKey(), nodes }, 30141)).path, /^M4 4h7v1h-7z/);
});

test("a computer's name in any script survives the code", () => {
  assert.notDeepEqual(qrCode("张"), qrCode(String.fromCharCode("张".charCodeAt(0) & 0xff)));
});

test("it asks for a password and for EasyTier before it turns on", async () => {
  const phone = phoneAccess();
  assert.deepEqual([(await phone.status()).state, (await phone.status()).password], ["off", "none"]);
  await assert.rejects(phone.enable(), { reason: "password-required" });
  saveWebPassword(password);
  process.env.PI_WEB_EASYTIER = file("missing");
  await assert.rejects(phone.enable(), { reason: "easytier-required" });
  process.env.PI_WEB_EASYTIER = file("easytier-core");
  for (const hostname of ["192.168.1.5", "localhost"]) {
    process.env.PI_WEB_HOSTNAME = hostname;
    await assert.rejects(phone.enable(), { reason: "unavailable" });
  }
  delete process.env.PI_WEB_HOSTNAME;
  assert.equal((await phone.status()).state, "off");
  assert.ok(!existsSync(key), "no key for someone who does not use it");
});

test("it runs, follows each change, signs a phone in, and stops", posix, async () => {
  const phone = phoneAccess();
  await phone.enable();
  await until(async () => (await phone.status()).state === "waiting");
  assert.deepEqual((await phone.status()).nodes.map(({ name, connected, ms }) => [name, connected, ms]),
    DEFAULT_NODES.map((node, index) => [node, index === 0, index === 0 ? 12 : null]));
  assert.equal(statSync(key).mode & 0o777, 0o600);
  const [first] = starts();
  assert.match(first.args.join(" "), /^-c - --rpc-portal 127\.0\.0\.1:[1-9]\d+$/);
  assert.equal(first.et, null, "no ET_* variable overrides the configuration");
  const { networkSecret: secret } = JSON.parse(readFileSync(key, "utf8"));
  assert.ok(first.config.includes(secret) && phone.code().configText.includes(secret));
  assert.equal(phone.code().codeId, (await phone.status()).codeId);

  await assert.rejects(phone.changeNodes('tcp://a:1"'), { reason: "bad-nodes" });
  // A change that cannot be saved changes nothing.
  const before = phone.code().configText;
  if (process.getuid() !== 0) {
    chmodSync(dir, 0o500);
    await assert.rejects(phone.newKey(), { reason: "failed" });
    chmodSync(dir, 0o700);
  }
  assert.equal(phone.code().configText, before);
  assert.equal(starts().length, 1);

  // Two changes at once: one new process, with the last network.
  await Promise.all([phone.newKey(), phone.changeNodes("tcp://node.example.com:11010")]);
  await until(() => starts().length >= 2 && !isAlive(first.pid));
  await sleep(300);
  const alive = starts().filter(({ pid }) => isAlive(pid));
  assert.equal(alive.length, 1);
  assert.match(alive[0].config, /uri = "tcp:\/\/node\.example\.com"/);
  assert.ok(!alive[0].config.includes(secret));

  // Phones show with the way they come; one of the Pi Web app says its name.
  writeFileSync(file("phones"), "");
  const settings = await post("/settings", { address: "10.177.1.2", name: "小米 14" });
  assert.deepEqual(Object.keys(settings), ["name", "nodes", "flags"], "nothing secret: anyone on this computer can ask");
  let status;
  await until(async () => (status = await phone.status()).state === "connected");
  assert.deepEqual(status.phones, [
    { name: "小米 14", direct: true, ms: 4, via: null },
    { name: null, direct: false, ms: null, via: "tcp://node.example.com:11010" },
  ]);

  // The scanned code signs in, and the next one is another.
  const { codeId } = status;
  const { login } = JSON.parse(phone.code().appText);
  const { cookies: [cookie] } = await post("/", { code: login });
  assert.ok(isValidWebSessionToken(/^pi_web_session_http=([^;]+);/.exec(cookie)[1], password));
  assert.notEqual((await phone.status()).codeId, codeId);

  // It comes back after a crash, and ends with the switch.
  const { pid } = starts().at(-1);
  process.kill(pid, "SIGKILL");
  await until(() => starts().at(-1).pid !== pid);
  await phone.disable();
  await until(() => !isAlive(starts().at(-1).pid));
  assert.equal((await phone.status()).state, "off");
  assert.equal(phone.code(), null);
  assert.ok(!existsSync(`${key}.lock`));
  rmSync(file("phones"));
});

test("one of two servers has it; the other says so, and can turn it off", posix, async () => {
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(other);
  let asked = 0;
  const phone = phoneAccess({ isServer: () => Boolean(++asked) });
  writeFileSync(`${key}.lock`, JSON.stringify({ pid: other.pid, port: 30999 }));
  const before = starts().length;
  // Turned on over there.
  writeFileSync(key, readFileSync(key, "utf8").replace('"enabled": false', '"enabled": true'));
  const status = await phone.status();
  assert.deepEqual([status.state, status.port, status.codeId], ["elsewhere", 30999, null]);
  await assert.rejects(phone.newKey(), { reason: "elsewhere" });
  await sleep(500);
  await phone.status();
  assert.equal(starts().length, before);
  assert.equal(asked, 1, "what the other pid runs is asked once");

  // The other one is gone: this one takes over by itself.
  other.kill("SIGKILL");
  await until(async () => (await phone.status()).state === "waiting");
  assert.equal(JSON.parse(readFileSync(`${key}.lock`, "utf8")).pid, process.pid);
  // Turned off from elsewhere.
  writeFileSync(key, readFileSync(key, "utf8").replace('"enabled": true', '"enabled": false'));
  await until(() => !isAlive(starts().at(-1).pid));
  assert.equal((await phone.status()).state, "off");
});

test("on Windows a lock from before a restart is known by the port, whatever Node.js program has its pid now", posix, async (t) => {
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(other);
  const own = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...own, value: "win32" });
  t.after(() => Object.defineProperty(process, "platform", own));
  const before = readFileSync(key, "utf8");
  writeFileSync(key, before.replace('"enabled": false', '"enabled": true'));
  t.after(() => writeFileSync(key, before));
  // There is no tasklist here, which counts as "a server", as node.exe does there.
  const phone = phoneAccess({ isServer: undefined, lookMs: 60_000 });
  writeFileSync(`${key}.lock`, JSON.stringify({ pid: other.pid, port: 30999 }));
  assert.equal((await phone.status()).state, "elsewhere");
  phone.end();
  const restarted = phoneAccess({ isServer: undefined, lookMs: 60_000 });
  writeFileSync(`${key}.lock`, JSON.stringify({ pid: other.pid, port: 30141 }));
  assert.equal((await restarted.status()).state, "starting");
  assert.ok(!existsSync(`${key}.lock`));
});

test("easytier-core ends with a server that is killed", posix, async () => {
  writeFileSync(key, readFileSync(key, "utf8").replace('"enabled": false', '"enabled": true'));
  const server = spawn(process.execPath, ["--input-type=module", "-e", `
    import { createJiti } from ${JSON.stringify(import.meta.resolve("jiti"))};
    const { PhoneAccess } = await createJiti(${JSON.stringify(import.meta.url)}).import("./runtime.ts");
    const phone = new PhoneAccess();
    await phone.resume();
    setInterval(() => {}, 1000);
  `], { env: process.env, stdio: ["ignore", "inherit", "inherit"], cwd: fileURLToPath(new URL("../..", import.meta.url)) });
  children.push(server);
  const before = starts().length;
  await until(() => starts().length > before);
  const { pid } = starts().at(-1);
  await until(() => JSON.parse(readFileSync(`${key}.lock`, "utf8")).corePid === pid);
  server.kill("SIGKILL");
  await until(() => !isAlive(pid));

  // A lock that a dead server left keeps nobody out.
  const phone = phoneAccess();
  await phone.resume();
  await until(async () => (await phone.status()).state === "waiting");
  // A password deleted by hand does not open the server while phones can come in.
  rmSync(file("pi-web-password"));
  assert.equal((await phone.status()).password, "stored");
  phone.end();
  assert.equal((await phone.status()).state, "no-password");
  saveWebPassword(password);
});

test("after an update of Pi Web the old EasyTier runs until the new one is in", { skip: posix.skip || !EASYTIER_BUILDS[`${process.platform}-${process.arch}`] }, async (t) => {
  const build = EASYTIER_BUILDS[`${process.platform}-${process.arch}`], own = { ...build };
  const downloads = join(dir, "pi-web-easytier", `${process.platform}-${process.arch}`);
  const given = process.env.PI_WEB_EASYTIER;
  t.after(() => { Object.assign(build, own); process.env.PI_WEB_EASYTIER = given; rmSync(downloads, { recursive: true }); });
  delete process.env.PI_WEB_EASYTIER;
  mkdirSync(join(downloads, "v1.0.0"), { recursive: true });
  copyFileSync(given, join(downloads, "v1.0.0", "easytier-core"));
  const program = readFileSync(given);
  const packed = zip(["easytier/easytier-core", program]);
  Object.assign(build, { size: packed.length, sha256: createHash("sha256").update(packed).digest("hex") });
  const answers = [];
  t.mock.method(globalThis, "fetch", (url, { signal }) => new Promise((resolve, reject) => {
    answers.push(resolve);
    signal.addEventListener("abort", () => reject(signal.reason));
  }));
  const before = starts().length;

  // Turned off on the way: nothing goes on behind the switch.
  const phone = phoneAccess();
  await phone.enable();
  await until(async () => (await phone.status()).state === "waiting");
  assert.equal(answers.length, 1);
  assert.ok((await phone.status()).easytier.downloading);
  await phone.disable();
  assert.equal((await phone.status()).easytier.downloading, null);

  await phone.enable();
  await until(async () => (await phone.status()).state === "waiting");
  const old = starts().at(-1);
  assert.ok(isAlive(old.pid));
  assert.deepEqual(readdirSync(downloads), ["v1.0.0"]);
  const { codeId } = await phone.status();
  answers[1](new Response(packed));
  await until(() => starts().length === before + 3 && !isAlive(old.pid));
  await until(async () => (await phone.status()).state === "waiting");
  assert.equal((await phone.status()).codeId, codeId, "no phone has to scan again");
  assert.deepEqual(readdirSync(downloads), [`v${EASYTIER_VERSION}`]);

  // The next start has nothing to fetch.
  await phone.disable();
  await phone.enable();
  await until(async () => (await phone.status()).state === "waiting");
  assert.equal(answers.length, 2);
  phone.end();
});

test("without the new EasyTier the old one stays, and the download is tried again", { skip: posix.skip || !EASYTIER_BUILDS[`${process.platform}-${process.arch}`] }, async (t) => {
  const downloads = join(dir, "pi-web-easytier", `${process.platform}-${process.arch}`);
  const given = process.env.PI_WEB_EASYTIER;
  t.after(() => { process.env.PI_WEB_EASYTIER = given; rmSync(downloads, { recursive: true }); });
  delete process.env.PI_WEB_EASYTIER;
  mkdirSync(join(downloads, "v1.0.0"), { recursive: true });
  copyFileSync(given, join(downloads, "v1.0.0", "easytier-core"));
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response("", { status: 503 }));
  const timeout = globalThis.setTimeout;
  const waits = [];
  t.mock.method(globalThis, "setTimeout", (call, ms, ...args) => {
    if (ms >= 60_000) waits.push(ms);
    return timeout(call, ms >= 60_000 ? 20 : ms, ...args);
  });
  const before = starts().length;
  const phone = phoneAccess();
  await phone.enable();
  await until(() => fetched.mock.callCount() >= 4);
  await until(async () => (await phone.status()).state === "waiting");
  assert.deepEqual(waits.slice(0, 4), [60_000, 600_000, 21_600_000, 21_600_000].slice(0, waits.length));
  assert.equal(starts().length, before + 1, "the running one is left alone");
  phone.end();
  const calls = fetched.mock.callCount();
  await new Promise((resolve) => timeout(resolve, 200));
  assert.equal(fetched.mock.callCount(), calls);
});

test("why easytier-core does not run is told", posix, async () => {
  writeFileSync(file("broken"), "");
  const phone = phoneAccess();
  await phone.resume();
  await until(async () => (await phone.status()).state === "failed");
  assert.equal((await phone.status()).failure, "no luck");
  await phone.disable();
  removeWebPassword();
});
