// Phone access of the desktop apps: runs EasyTier's easytier-core, which
// carries a phone's connection to Pi Web on 127.0.0.1, and serves the page
// that sets a phone up. Both launchers (macOS, Windows) start it with the
// bundled Node.js next to the server and end it with it; they turn the
// server's password on first, which this never does.
//
//   PI_WEB_PHONE_PORT     Pi Web's port
//   PI_WEB_PHONE_PASSWORD Pi Web's password, to sign in a phone that scans the code
//   PI_WEB_PHONE_NETWORK  the file that keeps the network's key
//   PI_WEB_PHONE_LOG      the log to write
//   PI_WEB_PHONE_STRINGS  the Localizable.strings of the app's language
//
// The one line on stdout, `setup <url>`, names the page: the launcher's menu
// opens it. Its path carries a token, new at each start. What ends this
// process on its own is a line on stderr, which the launcher shows.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { createServer } from "node:http";
import { hostname } from "node:os";
import { createInterface } from "node:readline";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { parseStrings } from "../locales/strings.mjs";
import { startGate } from "./gate.mjs";
import { LoginCode, loginServer } from "./login.mjs";
import { COMPUTER_ADDRESS, DEFAULT_NODES, computerConfig, coreArguments, loadNetwork, newKey, nodeAt, nodesOf, parseNodes, phoneCode, phoneConfig, phoneSettings, saveNetwork, withNodes } from "./network.mjs";
import { contentSecurityPolicy, renderPage } from "./page.mjs";
import { members } from "./peers.mjs";

const { PI_WEB_PHONE_PORT: port, PI_WEB_PHONE_NETWORK: networkFile, PI_WEB_PHONE_LOG: logFile, PI_WEB_PHONE_STRINGS: stringsFile } = process.env;
const core = process.env.PI_WEB_PHONE_CORE
  ?? fileURLToPath(new URL(`../easytier/easytier-core${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));

const LOG_LIMIT = 1024 * 1024;
const RETRY_MS = [1_000, 5_000, 30_000];
/** easytier-core that ran this long had no trouble to start. */
const STEADY_MS = 60_000;
/** How long the first connection to a node may take before the page says it fails. */
const NODE_GRACE_MS = 15_000;

// Its owner's alone: the setup page's address in it opens the key.
try {
  rmSync(logFile, { force: true });
  writeFileSync(logFile, "", { mode: 0o600 });
} catch {}
function log(line) {
  // A full disk or a deleted folder costs the log, not the connection.
  try {
    // Weeks of a phone coming and going: start over rather than grow for ever.
    if ((statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > LOG_LIMIT) writeFileSync(logFile, "");
    appendFileSync(logFile, `${line}\n`, { mode: 0o600 });
  } catch {}
}

process.on("uncaughtException", (error) => {
  log(error?.stack ?? String(error));
  try { writeSync(2, `${error?.message ?? error}\n`); } catch {}
  process.exit(1);
});

const strings = parseStrings(readFileSync(stringsFile, "utf8"));
const lang = basename(dirname(stringsFile), ".lproj");
const network = loadNetwork(networkFile);
const computer = computerName();
const { PI_WEB_PHONE_PASSWORD: password } = process.env;
const loginCode = new LoginCode();
/** What phones with the Pi Web app call themselves, by their address: EasyTier would tell the nodes too. */
const phoneNames = new Map();
const gatePort = await startGate({ key: network.gateKey, port: network.gatePort, webPort: port, login: loginServer({ code: loginCode, webPort: port, password, log, settings }) });
if (gatePort !== network.gatePort) {
  if (network.gatePort) log(`port ${network.gatePort} is taken: phones have to scan the code again`);
  network.gatePort = gatePort;
  saveNetwork(networkFile, network);
}

/** A phone is connected. */
function settings({ address, name }) {
  if (/^10\.177\.\d{1,3}\.\d{1,3}$/.test(address) && typeof name === "string") {
    // Each connection has an address of its own.
    phoneNames.delete(address);
    phoneNames.set(address, name.slice(0, 40));
    if (phoneNames.size > 100) phoneNames.delete(phoneNames.keys().next().value);
  }
  return phoneSettings(network, computer);
}

/** As the user knows it: a Mac's host name can be one the router gave it. */
function computerName() {
  if (process.platform === "darwin") {
    try {
      return execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
    } catch {}
  }
  return hostname();
}

// MARK: easytier-core

let child = null;
/** Its management port. */
let corePort;
let since = Date.now();
let failures = 0;
let retry;
let stopping = false;
/** A process is on its way: for one that ends first, or for its port. */
let starting = false;

async function status() {
  const all = nodesOf(network);
  const answer = (state, phones = [], nodes = []) => ({
    state,
    phones: phones.map(({ address, host, ...way }) => ({ name: phoneNames.get(address) || (host === "phone" ? null : host), ...way })),
    nodes: all.map((name) => {
      const found = nodes.find((node) => node.name === name);
      return { name, connected: Boolean(found), ms: found?.ms ?? null };
    }),
  });
  if (starting) return answer("starting");
  if (!child) return answer("failed");
  // It does not answer in its first moments.
  const { phones: others, nodes } = await members(corePort, nodeAt(network)).catch(() => ({}));
  // After a restart the nodes still tell of this computer's last easytier-core for a while.
  const phones = others?.filter(({ address }) => address !== COMPUTER_ADDRESS);
  if (phones?.length) return answer("connected", phones, nodes);
  if (nodes?.length) return answer("waiting", phones, nodes);
  return answer(Date.now() - since > NODE_GRACE_MS ? "offline" : "starting");
}

async function startCore() {
  starting = true;
  const { port: free, args } = await coreArguments();
  if (stopping) process.exit(0);
  starting = false;
  since = Date.now();
  corePort = free;
  // easytier-core reads ET_* variables over its configuration.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ET_|PI_WEB_)/i.test(name)));
  const started = spawn(core, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const startedAt = since;
  child = started;
  for (const stream of [started.stdout, started.stderr]) {
    createInterface({ input: stream }).on("line", log);
  }
  let ended = false;
  const end = (why) => {
    if (ended) return;
    ended = true;
    log(`easytier-core ended: ${why}`);
    if (child !== started) return;
    child = null;
    if (stopping) process.exit(0);
    if (Date.now() - startedAt > STEADY_MS) failures = 0;
    retry = setTimeout(startCore, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
  };
  started.on("error", (error) => end(error.message));
  started.on("exit", (code, signal) => end(signal ?? `exit code ${code}`));
  started.stdin.on("error", () => {});
  started.stdin.end(computerConfig(network, port));
}

/** With a new key or node: a new process, once the old one is gone. */
function restartCore() {
  failures = 0;
  if (starting) return;  // The one on its way reads the newest network.
  clearTimeout(retry);
  const old = child;
  if (!old) return startCore();
  child = null;
  starting = true;
  old.once("exit", startCore);
  kill(old);
}

function kill(running) {
  running.kill();
  setTimeout(() => running.kill("SIGKILL"), 3_000).unref();
}

// Whatever ends this process, an error included, ends easytier-core. Only
// SIGKILL does not come by here: the launchers see to that.
process.on("exit", () => child?.kill("SIGKILL"));

// exit-with-app.cjs sends SIGTERM too, once the app is gone. On Windows no
// signal arrives: easytier-core ends with this process there (libuv's job).
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (child) kill(child);
    else process.exit(0);
  });
}

// MARK: The setup page

const token = randomBytes(24).toString("base64url");
let origin;

async function readJson(request) {
  let text = "";
  for await (const chunk of request) {
    text += chunk;
    if (text.length > 4_096) throw new Error("too long");
  }
  return JSON.parse(text);
}

async function answer(request, response) {
  const send = (code, type, body, headers = {}) =>
    response.writeHead(code, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", ...headers }).end(body);
  // The Host check is against DNS rebinding, the token against everything
  // else on this computer that can reach the port.
  const [, given, action = "", ...rest] = new URL(request.url, origin).pathname.split("/");
  if (`http://${request.headers.host}` !== origin || given !== token || rest.length) return send(404, "text/plain", "Not found");

  if (request.method === "GET") {
    if (action === "") {
      const nonce = randomBytes(16).toString("base64");
      const code = phoneCode(network, { port, computer, login: loginCode.current });
      const page = renderPage({ strings, lang, nonce, port, code, config: phoneConfig(network, port), nodes: nodesOf(network), defaultNodes: DEFAULT_NODES });
      return send(200, "text/html", page, { "Content-Security-Policy": contentSecurityPolicy(nonce) });
    }
    if (action === "status") return send(200, "application/json", JSON.stringify({ ...await status(), login: loginCode.current }));
    if (action === "pi-web-phone.toml") {
      return send(200, "application/toml", phoneConfig(network, port), { "Content-Disposition": 'attachment; filename="pi-web-phone.toml"' });
    }
  }
  if (request.method === "POST" && request.headers.origin === origin) {
    let changed;
    // No phone gets in with the old key, so none has to be found.
    if (action === "key") changed = { ...network, ...newKey(), formerNodes: {} };
    else if (action === "nodes") {
      const nodes = parseNodes((await readJson(request)).nodes);
      if (!nodes) return send(400, "application/json", "{}");
      // Kept only when the user's own, so a later default reaches everyone else.
      changed = withNodes(network, nodes.join() === DEFAULT_NODES.join() ? null : nodes);
    } else return send(404, "text/plain", "Not found");
    // Saved first: a change that cannot be kept must not reach the page's code.
    saveNetwork(networkFile, changed);
    Object.assign(network, changed);
    restartCore();
    return send(200, "application/json", "{}");
  }
  return send(404, "text/plain", "Not found");
}

const server = createServer((request, response) => {
  answer(request, response).catch((error) => {
    log(`setup page: ${error.message}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(0, "127.0.0.1", () => {
  origin = `http://127.0.0.1:${server.address().port}`;
  const url = `${origin}/${token}/`;
  log(`setup page: ${url}`);
  process.stdout.write(`setup ${url}\n`);
  startCore();
});
