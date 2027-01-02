// Opens a running Pi Web as a phone does, over EasyTier: a node and a "phone",
// both easytier-core on this computer, and the configuration from Settings.
// Turns phone access on, and replaces its network's nodes: run it against a
// scratch copy, as the Windows workflow does. The password must be set.
//
//   node packaging/phone-access/e2e.mjs <easytier-core> <Pi Web port> <password>

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import { request } from "node:https";
import { createServer } from "node:net";
import { networkInterfaces } from "node:os";
import { connect } from "node:tls";

import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { WEB_PROTOCOL, gatePin } = await jiti.import("../../lib/phone-access/gate.ts");
const { COMPUTER_ADDRESS, coreArguments } = await jiti.import("../../lib/phone-access/network.ts");

const [core, port, password] = process.argv.slice(2);
const origin = `http://127.0.0.1:${port}`;
const basic = (secret) => `Basic ${Buffer.from(`pi:${secret}`).toString("base64")}`;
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

/** A service of this computer that no phone may reach. */
const hidden = createServer((socket) => socket.end("private")).listen(0, "127.0.0.1");
await new Promise((resolve) => hidden.once("listening", resolve));

const children = [];
async function easytier(name, config) {
  const child = spawn(core, (await coreArguments()).args, { stdio: ["pipe", "pipe", "pipe"] });
  child.output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => { child.output += data; });
  child.on("exit", (code) => { child.output += `\n${name} exited: ${code}`; });
  child.stdin.end(config);
  children.push([name, child]);
  return child;
}

try {
  const ask = async (path, body) => {
    const response = await fetch(`${origin}/api/phone-access${path}`, {
      headers: { Authorization: basic(password), "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
    });
    const answer = await response.json();
    assert.equal(response.status, 200, JSON.stringify(answer));
    return answer;
  };
  const state = () => ask("");
  await ask("", { action: "enable" });

  const node = `tcp://${ownAddress()}:${await freePort()}`;
  await easytier("node", `instance_name = "node"
listeners = ["${node}"]
[network_identity]
network_name = "e2e-node"
network_secret = "e2e-node"
[flags]
no_tun = true
`);
  await ask("", { action: "nodes", nodes: node });
  await until("the computer at the node", async () => (await state()).state === "waiting");
  console.log("computer: at the node, no phone yet");

  // Pi Web has the phone's port on this computer. The second forward tries
  // for a port of this computer that is not Pi Web's.
  const [phonePort, otherPort, gatePort] = [await freePort(), await freePort(), await freePort()];
  const { appText, configText } = await ask("/code");
  const code = JSON.parse(appText);
  const config = configText.replace(`bind_addr = "127.0.0.1:${port}"`, `bind_addr = "127.0.0.1:${phonePort}"`);
  assert.ok(config.includes(`"127.0.0.1:${phonePort}"`));
  await easytier("phone", config.replace("[[port_forward]]", `[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${otherPort}"
dst_addr = "${COMPUTER_ADDRESS}:${hidden.address().port}"

[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${gatePort}"
dst_addr = "${COMPUTER_ADDRESS}:${code.gate}"

[[port_forward]]`));

  const phone = `http://127.0.0.1:${phonePort}`;
  await until("Pi Web on the phone", async () => (await fetch(`${phone}/login`, { signal: AbortSignal.timeout(5_000) })).ok);
  // At first it can come through the node.
  await until("the phone in the status, connected directly", async () => { const { phones } = await state(); return phones.length === 1 && phones[0].direct; });
  console.log("phone: Pi Web answers, connected directly");

  const get = async (path, secret) => (await fetch(phone + path, { redirect: "manual", headers: secret ? { Authorization: basic(secret) } : {} })).status;
  // The right one first: a wrong one makes the next attempt wait.
  const answers = { page: await get("/"), right: await get("/api/sessions", password), none: await get("/api/sessions"), wrong: await get("/api/sessions", `${password}-wrong`) };
  console.log("phone:", answers);
  assert.ok(answers.page >= 300 && answers.page < 400, "the page asks to sign in");
  assert.deepEqual([answers.right, answers.none, answers.wrong], [200, 401, 401]);

  // The Pi Web app's way: the gate, once it has shown the key the code names.
  const gate = { host: "127.0.0.1", port: gatePort, rejectUnauthorized: false };
  const check = (socket) => assert.equal(gatePin(socket.getPeerX509Certificate().publicKey.export({ type: "spki", format: "pem" })), code.pin);
  const post = (path, body) => new Promise((resolve, reject) => {
    const sent = request({ ...gate, path, method: "POST", agent: false, timeout: 8_000 }, async (response) => {
      check(response.socket);
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode, body: JSON.parse(text) });
    });
    sent.once("error", reject).once("timeout", () => sent.destroy(new Error("no answer")));
    sent.end(JSON.stringify(body));
  });
  const redeem = () => post("/", { code: code.login });
  const redeemed = await redeem();
  assert.equal(redeemed.status, 200);
  const cookie = redeemed.body.cookies[0].split(";")[0];
  const web = connect({ ...gate, ALPNProtocols: [WEB_PROTOCOL], timeout: 8_000 });
  web.once("timeout", () => web.destroy(new Error("no answer")));
  web.once("secureConnect", () => web.write(`GET /api/sessions HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nCookie: ${cookie}\r\nConnection: close\r\n\r\n`));
  let answer = "";
  for await (const chunk of web) answer += chunk;
  assert.match(answer, /^HTTP\/1\.1 200 /);
  const settings = await post("/settings", { address: "10.177.1.2", name: "e2e" });
  assert.deepEqual([settings.status, settings.body.nodes], [200, [node]]);
  assert.equal((await redeem()).status, 401);
  console.log("phone: the computer proves itself; the code signs in, once");

  await assert.rejects(fetch(`http://127.0.0.1:${otherPort}/`, { signal: AbortSignal.timeout(8_000) }));
  console.log("phone: another port of the computer does not answer");

  // Nor is a phone open to the network's other devices. "open" is a phone
  // without that limit: that it can be reached shows that the check can fail.
  const service = createHttpServer((_, response) => response.end("private")).listen(0, "127.0.0.1");
  service.unref();  // A failed check must end this process too.
  await new Promise((resolve) => service.once("listening", resolve));
  // Addresses of their own: two that ask for one at the same moment can get the same.
  const targets = [];
  for (const [name, address, change] of [
    ["closed", "10.177.170.21", (text) => text],
    ["open", "10.177.170.22", (text) => text.replace(/^(tcp|udp)_whitelist.*\n/gm, "")],
  ]) {
    const own = config.replace(`127.0.0.1:${phonePort}`, `127.0.0.1:${await freePort()}`).replace("dhcp = true", `ipv4 = "${address}/24"`);
    assert.ok(own.includes(address));
    const child = await easytier(name, change(own));
    await until(`${name} in the network`, () => child.output.includes("new peer added"));
    targets.push(address);
  }
  const ports = [await freePort(), await freePort()];
  await easytier("other device", config.replace(`127.0.0.1:${phonePort}`, `127.0.0.1:${await freePort()}`) + targets.map((address, index) => `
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
  console.error(error);
  process.exitCode = 1;
} finally {
  for (const [, child] of children) child.kill();
  hidden.close();
}
