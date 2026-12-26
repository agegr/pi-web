// Opens a running desktop app's Pi Web as a phone does, over EasyTier: a node
// and a "phone", both easytier-core on this computer, and the configuration
// from the app's setup page. Needs phone access on in the app, and replaces its
// network's nodes: run it against a scratch copy, as the Windows workflow does.
//
//   node packaging/phone-access/e2e.mjs <easytier-core> <phone-access.log> <Pi Web port> <password>

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";

import { COMPUTER_ADDRESS, coreArguments } from "./network.mjs";

const [core, logFile, port, password] = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, seconds = 25) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(300)) {
    try {
      const value = await check();
      if (value) return value;
    } catch {}
  }
  throw new Error(`not within ${seconds} s: ${what}`);
}

function freePort() {
  return new Promise((resolve) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
}

/**
 * This computer's own network address, for the node: easytier-core connects
 * from a network interface, and Windows lets nothing on one reach 127.0.0.1.
 */
function ownAddress() {
  const found = Object.entries(networkInterfaces())
    .filter(([name]) => !/^(utun|tun)/.test(name))
    .flatMap(([, addresses]) => addresses)
    .find(({ family, internal, address }) => family === "IPv4" && !internal && !address.startsWith("169.254."));
  if (!found) throw new Error("no network connection");
  return found.address;
}

const children = [];
async function easytier(name, config) {
  const child = spawn(core, await coreArguments(), { stdio: ["pipe", "pipe", "pipe"] });
  child.output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { child.output += data; });
  child.on("exit", (code) => { child.output += `\n${name} exited: ${code}`; });
  child.stdin.end(config);
  children.push([name, child]);
  return child;
}

try {
  const setup = await until("a setup page in the log", () => /setup page: (http:\S+)/.exec(readFileSync(logFile, "utf8"))?.[1]);
  const { origin, port: setupPort } = new URL(setup);
  const state = async () => (await fetch(`${setup}status`)).json();

  const node = `tcp://${ownAddress()}:${await freePort()}`;
  await easytier("node", `instance_name = "node"
listeners = ["${node}"]
[network_identity]
network_name = "e2e-node"
network_secret = "e2e-node"
[flags]
no_tun = true
`);
  const changed = await fetch(`${setup}nodes`, { method: "POST", headers: { Origin: origin }, body: JSON.stringify({ nodes: node }) });
  assert.equal(changed.status, 200);
  await until("the computer at the node", async () => (await state()).state === "waiting");
  console.log("computer: at the node, no phone yet");

  // Pi Web has the phone's port on this computer. The second forward tries
  // for a port of this computer that is not Pi Web's.
  const [phonePort, otherPort, loginPort] = [await freePort(), await freePort(), await freePort()];
  const signIn = JSON.parse(JSON.parse(/^const code = (".*");$/m.exec(await (await fetch(setup)).text())[1])).login;
  const config = (await (await fetch(`${setup}pi-web-phone.toml`)).text()).replace(`bind_addr = "127.0.0.1:${port}"`, `bind_addr = "127.0.0.1:${phonePort}"`);
  assert.ok(config.includes(`"127.0.0.1:${phonePort}"`));
  await easytier("phone", config.replace("[[port_forward]]", `[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${otherPort}"
dst_addr = "${COMPUTER_ADDRESS}:${setupPort}"

[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${loginPort}"
dst_addr = "${COMPUTER_ADDRESS}:${signIn.port}"

[[port_forward]]`));

  const phone = `http://127.0.0.1:${phonePort}`;
  await until("Pi Web on the phone", async () => (await fetch(`${phone}/login`, { signal: AbortSignal.timeout(5_000) })).ok);
  assert.equal((await until("the phone in the status", async () => { const s = await state(); return s.state === "connected" && s; })).phones, 1);
  console.log("phone: Pi Web answers, connected directly");

  const get = async (path, secret) => (await fetch(phone + path, { redirect: "manual", headers: secret ? { Authorization: `Basic ${Buffer.from(`pi:${secret}`).toString("base64")}` } : {} })).status;
  // The right one first: a wrong one makes the next attempt wait.
  const answers = { page: await get("/"), right: await get("/api/sessions", password), none: await get("/api/sessions"), wrong: await get("/api/sessions", `${password}-wrong`) };
  console.log("phone:", answers);
  assert.ok(answers.page >= 300 && answers.page < 400, "the page asks to sign in");
  assert.deepEqual([answers.right, answers.none, answers.wrong], [200, 401, 401]);

  const redeem = () => fetch(`http://127.0.0.1:${loginPort}/`, { method: "POST", body: JSON.stringify({ code: signIn.code }), signal: AbortSignal.timeout(8_000) });
  const redeemed = await redeem();
  assert.equal(redeemed.status, 200);
  const cookie = (await redeemed.json()).cookies[0].split(";")[0];
  assert.equal((await fetch(`${phone}/api/sessions`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await redeem()).status, 401);
  console.log("phone: the code signs in, once");

  await assert.rejects(fetch(`http://127.0.0.1:${otherPort}/`, { signal: AbortSignal.timeout(8_000) }));
  console.log("phone: another port of the computer does not answer");

  // Nor is a phone open to the network's other devices. "open" is a phone
  // without that limit: that it can be reached shows that the check can fail.
  const service = createHttpServer((_, response) => response.end("private")).listen(0, "127.0.0.1");
  await new Promise((resolve) => service.once("listening", resolve));
  const member = async (name, change) => {
    const child = await easytier(name, change(config.replace(`127.0.0.1:${phonePort}`, `127.0.0.1:${await freePort()}`)));
    return until(`an address for ${name}`, () => [...child.output.matchAll(/new=Some\(([\d.]+)/g)].at(-1)?.[1]);
  };
  const targets = [await member("closed", (text) => text), await member("open", (text) => text.replace(/^(tcp|udp)_whitelist.*\n/gm, ""))];
  const ports = [await freePort(), await freePort()];
  await member("other device", (text) => text + targets.map((address, index) => `
[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${ports[index]}"
dst_addr = "${address}:${service.address().port}"
`).join(""));
  const reach = async (index) => (await fetch(`http://127.0.0.1:${ports[index]}/`, { signal: AbortSignal.timeout(5_000) })).text();
  assert.equal(await until("the open phone from another device", () => reach(1)), "private");
  await assert.rejects(reach(0));
  service.close();
  service.closeAllConnections();
  console.log("other device: the phone's own ports do not answer");
} catch (error) {
  for (const [name, child] of children) console.error(`--- ${name}\n${child.output.slice(-3_000)}`);
  console.error(`--- app\n${readFileSync(logFile, "utf8").slice(-3_000)}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const [, child] of children) child.kill();
}
