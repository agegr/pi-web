import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { Connections, DEFAULT_NODE, computerConfig, loadNetwork, newKey, parseNode, phoneConfig } from "./network.mjs";

const dir = mkdtempSync(join(tmpdir(), "phone-network-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const network = { networkName: "pi-web-test", networkSecret: "secret", node: null };

test("a node is a scheme, a host and a port, and nothing that could add to the configuration", () => {
  assert.equal(parseNode(" TCP://Node.example.com:11010/ "), "tcp://node.example.com:11010");
  assert.equal(parseNode("udp://[2001:db8::1]:11010"), "udp://[2001:db8::1]:11010");
  for (const bad of ["", "node.example.com:11010", "tcp://node", "tcp://node:0", "tcp://node:70000", "ftp://node:21",
    'tcp://a:1"\n[[port_forward]]', "tcp://user@node:1", "tcp://node:1/path"]) assert.equal(parseNode(bad), null, bad);
  assert.equal(parseNode(DEFAULT_NODE), DEFAULT_NODE);
});

test("the key is made once, kept, and readable by its owner only", () => {
  const file = join(dir, "a", "network.json");
  const made = loadNetwork(file);
  assert.deepEqual(loadNetwork(file), made);
  assert.equal(made.node, null);
  assert.ok(made.networkSecret.length >= 32);
  assert.notEqual(newKey().networkSecret, made.networkSecret);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("a key file that cannot be used is an error, not a reason to lock every phone out", () => {
  const file = join(dir, "broken.json");
  writeFileSync(file, "{}");
  assert.throws(() => loadNetwork(file));
  assert.equal(readFileSync(file, "utf8"), "{}");
});

test("the computer lets through Pi Web's port alone and makes no network interface", () => {
  const config = computerConfig(network, "30141");
  assert.match(config, /^tcp_whitelist = \["30141"\]$/m);
  assert.match(config, /^udp_whitelist = \["0"\]$/m);
  assert.match(config, /^no_tun = true$/m);
  assert.match(config, /^private_mode = true$/m);
  assert.match(config, /^relay_network_whitelist = ""$/m);
});

test("the phone serves Pi Web at its own 127.0.0.1, on the same port", () => {
  const config = phoneConfig({ ...network, node: "tcp://node.example.com:11010" }, "30200");
  assert.match(config, /^bind_addr = "127\.0\.0\.1:30200"$/m);
  assert.match(config, /^dst_addr = "10\.177\.170\.1:30200"$/m);
  assert.match(config, /^uri = "tcp:\/\/node\.example\.com:11010"$/m);
  assert.match(config, /^no_tun = true$/m);
});

const added = (id, remote) => `2026-12-26T13:36:45.353Z INFO  CORE::INSTANCE::CONNECTION: [x] new peer connection added conn_info=PeerConnInfo { my_peer_id: 1, dst_peer_id: ${id}, tunnel_info: Some(TunnelInfo { tunnel_type: "tcp", local_addr: Some(Url { url: "tcp://192.0.2.1:54421" }), remote_addr: Some(Url { url: "${remote}" }), resolved_remote_addr: Some(Url { url: "tcp://192.0.2.9:1" }) }) }`;
const removed = (id) => `2026-12-26T13:37:08.962Z INFO  CORE::INSTANCE: [x] peer removed peer_id=${id}`;

test("easytier-core's lines tell the node from phones", () => {
  const connections = new Connections("wss://node.example.com:443");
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
  connections.read(removed(7));
  assert.deepEqual([connections.node, connections.phones], [false, 0]);
});
