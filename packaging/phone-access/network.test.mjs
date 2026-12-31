import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { gatePin, newGateKey } from "./gate.mjs";
import { DEFAULT_NODES, computerConfig, loadNetwork, newKey, nodeAt, parseNode, parseNodes, phoneCode, phoneConfig, phoneSettings, saveNetwork, withNodes } from "./network.mjs";

const dir = mkdtempSync(join(tmpdir(), "phone-network-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const network = { id: "0123456789ab", networkName: "pi-web-test", networkSecret: "secret", nodes: null, defaultNodes: DEFAULT_NODES, gatePort: 20123, gateKey: newGateKey() };

test("a node is a scheme, a host and a port, and nothing that could add to the configuration", () => {
  assert.equal(parseNode(" TCP://Node.example.com:11010/ "), "tcp://node.example.com:11010");
  assert.equal(parseNode("udp://[2001:db8::1]:11010"), "udp://[2001:db8::1]:11010");
  assert.equal(parseNode(" Node.example.com:11010 "), "node.example.com", "both TCP and UDP");
  assert.equal(parseNode("192.0.2.7:443"), "192.0.2.7:443");
  for (const bad of ["", "node", "node.example.com:0", "node.example.com:70000", "node.example.com/path", "999.1.1.1", "a..b", "tcp://node", "tcp://node:0", "tcp://node:70000", "ftp://node:21",
    'tcp://a:1"\n[[port_forward]]', "tcp://user@node:1", "tcp://node:1/path", "tcp://[:::::1]:1", "tcp://[1.2.3.4]:1", "tcp://999.1.1.1:1", "tcp://1.2.3:1", "tcp://a..b:1", "tcp://-a.example:1",
    `tcp://${"a".repeat(64)}.example:1`, `tcp://${"a.".repeat(130)}example:1`]) assert.equal(parseNode(bad), null, bad);
  assert.deepEqual(parseNodes(DEFAULT_NODES.join(", ")), DEFAULT_NODES);
  assert.deepEqual(parseNodes("tcp://a:1 tcp://A:1/,udp://b:2"), ["tcp://a:1", "udp://b:2"]);
  assert.equal(parseNodes("tcp://a:1, nonsense"), null);
  assert.equal(parseNodes(" "), null);
  assert.equal(parseNodes("a.b c.d e.f g.h").length, 4);
  assert.equal(parseNodes("a.b c.d e.f g.h tcp://i:1"), null, "each of the first four counts twice");
});

test("the key is made once, kept, and readable by its owner only", () => {
  const file = join(dir, "a", "network.json");
  const made = loadNetwork(file);
  assert.deepEqual(loadNetwork(file), made);
  assert.equal(made.nodes, null);
  assert.match(made.networkSecret, /^[a-km-np-z2-9]{20}$/, "100 bits, easy to type");
  assert.match(made.networkName, /^pi-web-[a-km-np-z2-9]{8}$/, "the nodes relay for this prefix alone");
  assert.notEqual(newKey().networkSecret, made.networkSecret);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("an earlier version's file keeps its key and gets what it lacks", () => {
  const file = join(dir, "earlier.json");
  const { networkName, networkSecret } = newKey();
  writeFileSync(file, JSON.stringify({ networkName, networkSecret, nodes: ["tcp://node.example.com:11010"] }));
  const network = loadNetwork(file);
  assert.deepEqual([network.networkName, network.networkSecret, network.nodes], [networkName, networkSecret, ["tcp://node.example.com:11010"]]);
  assert.match(network.id, /^[0-9a-f]{12}$/);
  assert.match(network.gateKey, /PRIVATE KEY/);
  assert.deepEqual(loadNetwork(file), network);
});

test("a damaged key file starts over; one that cannot be read is an error, not a reason to lock every phone out", () => {
  const file = join(dir, "broken.json");
  for (const text of ["", "\0\0\0", "{}", "null", '{"networkName":"pi-web-1"']) {
    writeFileSync(file, text);
    assert.equal(loadNetwork(file).networkSecret.length, 20);
  }
  assert.throws(() => loadNetwork(dir));
});

test("the computer lets through Pi Web's port and the gate's alone and makes no network interface", () => {
  const config = computerConfig(network, "30141");
  assert.match(config, /^tcp_whitelist = \["30141", "20123"\]$/m);
  assert.match(config, /^udp_whitelist = \["0"\]$/m);
  assert.match(config, /^no_tun = true$/m);
  assert.match(config, /^private_mode = true$/m);
  assert.match(config, /^relay_network_whitelist = ""$/m);
});

test("the phone serves Pi Web at its own 127.0.0.1, on the same port", () => {
  const config = phoneConfig({ ...network, nodes: ["tcp://node.example.com:11010"] }, "30200");
  assert.match(config, /^bind_addr = "127\.0\.0\.1:30200"$/m);
  assert.match(config, /^dst_addr = "10\.177\.170\.1:30200"$/m);
  assert.match(config, /^peer = \[\{ uri = "tcp:\/\/node\.example\.com" \}\]$/m);
  assert.match(config, /^tcp_whitelist = \["0"\]$/m, "nothing on the phone is open to the network");
  assert.match(config, /^udp_whitelist = \["0"\]$/m);
  assert.match(config, /^no_tun = true$/m);
  assert.match(config, /^enable_quic_proxy = true$/m);
});

test("both sides know every default node, over TCP and UDP", () => {
  for (const config of [computerConfig(network, "30141"), phoneConfig(network, "30141")]) {
    const peers = /^peer = (.*)$/m.exec(config);
    assert.ok(peers.index < config.indexOf("[network_identity]"), "a key after a table belongs to the table");
    assert.deepEqual([...peers[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]), DEFAULT_NODES.flatMap((node) => [`tcp://${node}`, `udp://${node}`]));
  }
});

test("a node is found by any of its URLs", () => {
  const at = nodeAt({ nodes: ["node.example.com", "wss://other.example.com:443"] });
  assert.deepEqual(["udp://node.example.com", "tcp://node.example.com:11010", "wss://other.example.com/", "udp://192.0.2.9:4000", ""].map(at),
    ["node.example.com", "node.example.com", "wss://other.example.com:443", undefined, undefined]);
});

test("with other nodes the computer stays where its phones look for it, for a month", () => {
  const day = 24 * 60 * 60_000, now = Date.now();
  const peers = (config) => [...config.matchAll(/uri = "([^"]*)"/g)].map((match) => match[1]);
  const typo = withNodes(network, ["tcp://typo.example.com:1"], now);
  const moved = withNodes(typo, ["tcp://node.example.com:1"], now + day);
  assert.deepEqual(peers(computerConfig(moved, "30141")), ["tcp://node.example.com:1", ...DEFAULT_NODES.flatMap((node) => [`tcp://${node}`, `udp://${node}`]), "tcp://typo.example.com:1"]);
  assert.deepEqual(peers(phoneConfig(moved, "30141")), ["tcp://node.example.com:1"], "a phone set up now needs the new one alone");
  assert.deepEqual(phoneSettings(moved, "Mac\n"), { name: "Mac", nodes: ["tcp://node.example.com:1"], flags: { enable_quic_proxy: true } });
  const back = withNodes(moved, null, now + 2 * day);
  assert.deepEqual(Object.keys(back.formerNodes), ["tcp://typo.example.com:1", "tcp://node.example.com:1"]);
  assert.deepEqual(Object.keys(withNodes(back, ["tcp://last.example.com:1"], now + 40 * day).formerNodes), DEFAULT_NODES);

  const file = join(dir, "moved.json");
  saveNetwork(file, moved);
  assert.deepEqual(loadNetwork(file), moved);
  saveNetwork(file, { ...moved, formerNodes: { "tcp://node.example.com:2": now - 1, 'tcp://a:1"': now + day, "tcp://node.example.com:1": now + day, "tcp://node.example.com:3": now + day } });
  assert.deepEqual(Object.keys(loadNetwork(file).formerNodes), ["tcp://node.example.com:3"]);
});

test("a version with other default nodes leaves the former ones as the user would", () => {
  const file = join(dir, "defaults.json");
  const before = { ...loadNetwork(file), defaultNodes: ["old.example.com", DEFAULT_NODES[0]] };
  saveNetwork(file, before);
  const after = loadNetwork(file);
  assert.equal(after.nodes, null, "still the default ones");
  assert.deepEqual(Object.keys(after.formerNodes), ["old.example.com"]);
  assert.match(computerConfig(after, "30141"), /"udp:\/\/old\.example\.com"/);
  assert.deepEqual(phoneSettings(after, "Mac").nodes, DEFAULT_NODES);
  assert.deepEqual(loadNetwork(file), after, "the month starts once");

  // Whoever has nodes of their own was not at the default ones.
  saveNetwork(file, { ...before, nodes: ["tcp://node.example.com:1"] });
  assert.deepEqual(loadNetwork(file).formerNodes, {});
  for (const damaged of [["a b\n"], "old.example.com", 5]) {
    saveNetwork(file, { ...before, defaultNodes: damaged });
    assert.deepEqual(loadNetwork(file).formerNodes, {});
  }
});

test("the Pi Web app's code names the computer and stays short enough to scan", () => {
  const login = "a".repeat(22);
  const code = phoneCode({ ...network, ...newKey() }, { port: "30141", computer: "张三的 MacBook Pro\n", login });
  const { piweb, name, id, port, gate, pin, nodes, login: given } = JSON.parse(code);
  assert.deepEqual({ piweb, name, id, port, gate, pin, nodes, given }, { piweb: 2, name: "张三的 MacBook Pro", id: network.id, port: 30141, gate: 20123, pin: gatePin(network.gateKey), nodes: DEFAULT_NODES, given: login });
  // A code of 57 by 57 holds no more.
  assert.ok(Buffer.byteLength(code) <= 271, `${Buffer.byteLength(code)} bytes`);
  assert.equal([...JSON.parse(phoneCode(network, { port: "1", computer: "🥧".repeat(99) })).name].length, 40);

  assert.match(loadNetwork(join(dir, "b", "network.json")).id, /^[0-9a-f]{12}$/);
  assert.equal(newKey().id, undefined, "the id outlives the key");
});
