import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { gatePin, newGateKey } from "./gate.mjs";
import { Connections, DEFAULT_NODES, computerConfig, loadNetwork, newKey, parseNode, parseNodes, phoneCode, phoneConfig } from "./network.mjs";

const dir = mkdtempSync(join(tmpdir(), "phone-network-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const network = { id: "0123456789ab", networkName: "pi-web-test", networkSecret: "secret", nodes: null, gatePort: 20123, gateKey: newGateKey() };

test("a node is a scheme, a host and a port, and nothing that could add to the configuration", () => {
  assert.equal(parseNode(" TCP://Node.example.com:11010/ "), "tcp://node.example.com:11010");
  assert.equal(parseNode("udp://[2001:db8::1]:11010"), "udp://[2001:db8::1]:11010");
  for (const bad of ["", "node.example.com:11010", "tcp://node", "tcp://node:0", "tcp://node:70000", "ftp://node:21",
    'tcp://a:1"\n[[port_forward]]', "tcp://user@node:1", "tcp://node:1/path", "tcp://[:::::1]:1", "tcp://[1.2.3.4]:1", "tcp://999.1.1.1:1", "tcp://1.2.3:1", "tcp://a..b:1", "tcp://-a.example:1",
    `tcp://${"a".repeat(64)}.example:1`, `tcp://${"a.".repeat(130)}example:1`]) assert.equal(parseNode(bad), null, bad);
  assert.deepEqual(parseNodes(DEFAULT_NODES.join(", ")), DEFAULT_NODES);
  assert.deepEqual(parseNodes("tcp://a:1 tcp://A:1/,udp://b:2"), ["tcp://a:1", "udp://b:2"]);
  assert.equal(parseNodes("tcp://a:1, nonsense"), null);
  assert.equal(parseNodes(" "), null);
});

test("the key is made once, kept, and readable by its owner only", () => {
  const file = join(dir, "a", "network.json");
  const made = loadNetwork(file);
  assert.deepEqual(loadNetwork(file), made);
  assert.equal(made.nodes, null);
  assert.ok(made.networkSecret.length >= 32);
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
    assert.ok(loadNetwork(file).networkSecret.length >= 32);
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
  assert.match(config, /^uri = "tcp:\/\/node\.example\.com:11010"$/m);
  assert.match(config, /^tcp_whitelist = \["0"\]$/m, "nothing on the phone is open to the network");
  assert.match(config, /^udp_whitelist = \["0"\]$/m);
  assert.match(config, /^no_tun = true$/m);
  assert.match(config, /^enable_quic_proxy = true$/m);
});

test("both sides know every default node", () => {
  for (const config of [computerConfig(network, "30141"), phoneConfig(network, "30141")]) {
    assert.deepEqual([...config.matchAll(/^\[\[peer\]\]\nuri = "(.*)"$/gm)].map((match) => match[1]), DEFAULT_NODES);
  }
});

const added = (id, remote) => `2026-12-26T13:36:45.353Z INFO  CORE::INSTANCE::CONNECTION: [x] new peer connection added conn_info=PeerConnInfo { my_peer_id: 1, dst_peer_id: ${id}, tunnel_info: Some(TunnelInfo { tunnel_type: "tcp", local_addr: Some(Url { url: "tcp://192.0.2.1:54421" }), remote_addr: Some(Url { url: "${remote}" }), resolved_remote_addr: Some(Url { url: "tcp://192.0.2.9:1" }) }) }`;
const removed = (id) => `2026-12-26T13:37:08.962Z INFO  CORE::INSTANCE: [x] peer removed peer_id=${id}`;

test("easytier-core's lines tell the node from phones", () => {
  const connections = new Connections(["wss://node.example.com:443", "tcp://192.0.2.77:11010"]);
  assert.equal(connections.read("2026 INFO new listener added listener=tcp://0.0.0.0:1"), false);
  assert.equal(connections.read(added(7, "wss://node.example.com/")), true);
  assert.deepEqual([connections.node, connections.phones], [true, 0]);
  connections.read(added(7, "udp://192.0.2.9:4000"));
  assert.equal(connections.phones, 0, "a second way to the node is still the node");
  connections.read(added(8, "udp://198.51.100.4:39945"));
  connections.read(added(8, "tcp://198.51.100.4:39946"));
  assert.equal(connections.phones, 1);
  assert.equal(connections.read(removed(8)), true);
  assert.equal(connections.read(removed(8)), false);
  connections.read(added(9, "tcp://192.0.2.77:11010"));
  connections.read(removed(7));
  assert.deepEqual([connections.node, connections.phones], [true, 0], "the other node is enough");
  connections.read(removed(9));
  assert.deepEqual([connections.node, connections.phones], [false, 0]);
});

test("the Pi Web app's code names the computer and stays short enough to scan", () => {
  const login = "a".repeat(22);
  const code = phoneCode({ ...network, ...newKey() }, { port: "30141", computer: "张三的 MacBook Pro\n", login });
  const { piweb, name, id, port, gate, pin, nodes, login: given } = JSON.parse(code);
  assert.deepEqual({ piweb, name, id, port, gate, pin, nodes, given }, { piweb: 2, name: "张三的 MacBook Pro", id: network.id, port: 30141, gate: 20123, pin: gatePin(network.gateKey), nodes: ["tcp://etpub01.665000.xyz", "tcp://etpub02.665000.xyz", "tcp://etpub03.665000.xyz"], given: login });
  // A code of 61 by 61 holds no more.
  assert.ok(Buffer.byteLength(code) <= 321, `${Buffer.byteLength(code)} bytes`);
  const own = ["tcp://[2001:db8::1]:11010", "tcp://node.example.com:443", "udp://node.example.com:11010"];
  assert.deepEqual(JSON.parse(phoneCode({ ...network, nodes: own }, { port: "1", computer: "x" })).nodes, ["tcp://[2001:db8::1]", ...own.slice(1)]);
  assert.equal([...JSON.parse(phoneCode(network, { port: "1", computer: "🥧".repeat(99) })).name].length, 40);

  assert.match(loadNetwork(join(dir, "b", "network.json")).id, /^[0-9a-f]{12}$/);
  assert.equal(newKey().id, undefined, "the id outlives the key");
});
