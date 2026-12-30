// The private EasyTier network that phone access runs on: its key, the
// configuration of each side, and what easytier-core says about connections.

import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, isIPv4, isIPv6 } from "node:net";
import { dirname } from "node:path";

import { gatePin, newGateKey } from "./gate.mjs";

/**
 * Where the computer and the phone find each other. Both connect to every
 * node, so one is enough and another may be down. They introduce the two; all
 * but the first also relay for those that find no direct way, and only for
 * networks named as newKey() does. Every phone keeps the names it was set up
 * with: a server may move behind its name, but a name changed here reaches only
 * phones set up afterwards. Up to 0.26.1 the first two were etpub01 and etpub02
 * under 665000.xyz, which have to lead to the same servers for as long as such
 * phones are around.
 */
export const DEFAULT_NODES = ["a.xdde.de", "b.xdde.de", "c.xdde.de", "d.xdde.de"];

/** The computer's address inside the network; no interface on either side carries it. */
export const COMPUTER_ADDRESS = "10.177.170.1";

const NODE_SCHEMES = ["tcp:", "udp:", "ws:", "wss:", "quic:"];

/** An IP address, or a name DNS could hold: easytier-core refuses to start with a malformed one. */
function isHost(host) {
  if (host.startsWith("[")) return isIPv6(host.slice(1, -1));
  if (/^[\d.]+$/.test(host)) return isIPv4(host);
  return host.length <= 253 && host.split(".").every((label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/**
 * A node address, or null: scheme, host and port as EasyTier takes them, nothing
 * else. Or a name with a dot in it, and a port if it is not 11010: a server that
 * takes both TCP and UDP there (nodeUrls).
 */
export function parseNode(text) {
  const trimmed = String(text).trim();
  const both = /^([a-z0-9.-]+\.[a-z0-9-]+)(?::(\d{1,5}))?$/i.exec(trimmed);
  if (both) {
    const [, host, port = "11010"] = both;
    if (!isHost(host) || Number(port) < 1 || Number(port) > 65535) return null;
    return host.toLowerCase() + (Number(port) === 11010 ? "" : `:${Number(port)}`);
  }
  const match = /^([a-z]+:)\/\/([a-z0-9.-]+|\[[0-9a-f:.]+\]):(\d{1,5})\/?$/i.exec(trimmed);
  if (!match) return null;
  const [, scheme, host, port] = match;
  if (!isHost(host)) return null;
  if (!NODE_SCHEMES.includes(scheme.toLowerCase()) || Number(port) < 1 || Number(port) > 65535) return null;
  return `${scheme.toLowerCase()}//${host.toLowerCase()}:${Number(port)}`;
}

/** The nodes in a text, separated by spaces or commas, or null when one is not a node. */
export function parseNodes(text) {
  const nodes = String(text).split(/[\s,]+/).filter(Boolean).map(parseNode);
  return nodes.length && !nodes.includes(null) && nodeUrls(nodes).length <= 8 ? [...new Set(nodes)] : null;
}

/** The nodes in use: the user's, or the default ones. */
export const nodesOf = (network) => network.nodes ?? DEFAULT_NODES;

/** Without 11010, which EasyTier fills in. */
const short = (url) => url.replace(/^((?:tcp|udp):.*):11010$/, "$1");

/**
 * What EasyTier connects to. Over TCP and UDP where the node takes both: it keeps
 * the two and uses the one that answers sooner, and some networks let only one
 * through. The Pi Web app does the same with the nodes of phoneCode().
 */
const nodeUrls = (nodes) => nodes.flatMap((node) => (node.includes("://") ? [node] : [`tcp://${node}`, `udp://${node}`])).map(short);

/** One spelling for a URL, without the default port. */
const comparable = (url) => (URL.canParse(url) ? short(new URL(url).href.replace(/\/$/, "")) : null);

/** Easy to type: no capitals, and none of 0, 1, l and o. 5 bits each. */
const LETTERS = "abcdefghijkmnpqrstuvwxyz23456789";
const letters = (count) => Array.from(randomBytes(count), (byte) => LETTERS[byte % 32]).join("");

/** The name is what tells one network from another at the node; the secret is what lets a device in. */
export function newKey() {
  return { networkName: `pi-web-${letters(8)}`, networkSecret: letters(20) };
}

/**
 * The stored network, or a new one. The id tells a phone with several computers
 * which one this is, and stays when the key changes. The gate is the Pi Web
 * app's way in (gate.mjs): its port, null before the first start, and its key.
 * `nodes` is null while they are the default.
 */
export function loadNetwork(file) {
  let kept = {};
  try {
    kept = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch (error) {
    // A file that is missing or damaged has no key to keep. One that cannot
    // be read has: a new key would lock out every phone, so that is an error.
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  // An earlier version's file has less in it: what it has stays.
  const { id, networkName, networkSecret, nodes, gatePort, gateKey } = kept;
  const network = {
    id: id ?? randomBytes(6).toString("hex"),
    ...(networkName && networkSecret ? { networkName, networkSecret } : newKey()),
    nodes: Array.isArray(nodes) ? parseNodes(nodes.join(" ")) : null,
    gatePort: gatePort ?? null,
    gateKey: gateKey ?? newGateKey(),
  };
  if (JSON.stringify(network) !== JSON.stringify(kept)) saveNetwork(file, network);
  return network;
}

export function saveNetwork(file, network) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, "", { mode: 0o600 });
  chmodSync(temp, 0o600);
  writeFileSync(temp, `${JSON.stringify(network, null, 2)}\n`, { flush: true });
  renameSync(temp, file);
}

// A JSON string is a TOML basic string.
const quote = JSON.stringify;

const common = (network) => `peer = [${nodeUrls(nodesOf(network)).map((url) => `{ uri = ${quote(url)} }`).join(", ")}]

[network_identity]
network_name = ${quote(network.networkName)}
network_secret = ${quote(network.networkSecret)}
`;

/**
 * No network interface (no_tun), so no administrator rights: EasyTier hands
 * connections to COMPUTER_ADDRESS to this computer's 127.0.0.1. Of those,
 * only Pi Web's port and the gate's pass. The listeners take any free port, and
 * strangers who find them get neither in (private_mode) nor through (the relay
 * list).
 */
export function computerConfig(network, port) {
  return `instance_name = "pi-web"
hostname = "pi-web"
ipv4 = "${COMPUTER_ADDRESS}/24"
dhcp = false
listeners = ["tcp://0.0.0.0:0", "udp://0.0.0.0:0"]
tcp_whitelist = [${[port, network.gatePort].map((p) => `"${p}"`).join(", ")}]
udp_whitelist = ["0"]

${common(network)}
[flags]
no_tun = true
private_mode = true
relay_network_whitelist = ""
`;
}

/**
 * What the Pi Web app scans, read by Pairing.parse() in pi-web-android. Short,
 * since a dense code is hard to scan: how to connect is the app's to know.
 * `pin` is how it knows this computer from another device with the network's
 * key, and `login` signs the phone in (login.mjs). `piweb` is the version of all
 * this: raise it with a change that released apps cannot read, and with it
 * Pairing.VERSION there, so that they ask for an update.
 */
export function phoneCode(network, { port, computer, login }) {
  const name = [...computer.trim()].slice(0, 40).join("");
  return JSON.stringify({ piweb: 2, id: network.id, name, network: network.networkName, key: network.networkSecret, port: Number(port), gate: network.gatePort, pin: gatePin(network.gateKey), nodes: nodesOf(network), login });
}

/**
 * The phone opens Pi Web at its own 127.0.0.1, which browsers treat as secure
 * without a certificate: that is what lets it install Pi Web as an app. The
 * port is the same on both sides, as Pi Web's Host check and the page expect.
 * Nothing comes in the other way: the whitelists keep other devices of the
 * network from what listens on the phone.
 *
 * Over QUIC, since EasyTier's own TCP has 16 KB on the way at most: about
 * 1 Mbit/s for a connection at 110 ms. The computer's side takes it as it is.
 *
 * This is for the EasyTier app; the Pi Web app makes its own from phoneCode().
 */
export function phoneConfig(network, port) {
  return `instance_name = "pi-web"
hostname = "phone"
dhcp = true
listeners = []
tcp_whitelist = ["0"]
udp_whitelist = ["0"]

${common(network)}
[[port_forward]]
proto = "tcp"
bind_addr = "127.0.0.1:${port}"
dst_addr = "${COMPUTER_ADDRESS}:${port}"

[flags]
no_tun = true
enable_quic_proxy = true
`;
}

/**
 * How to start easytier-core: its configuration, key included, comes through
 * stdin, not a second file or the process list. Its management port stays on
 * 127.0.0.1 (the default is every interface), at a port picked here: left to
 * pick one, easytier-core takes 15888 and gives up when another EasyTier on
 * this computer has it there.
 */
export async function coreArguments() {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return ["-c", "-", "--rpc-portal", `127.0.0.1:${port}`];
}

/**
 * Follows easytier-core's event lines. A connection the computer has is a
 * direct one: to a node, or to a phone. (A phone that only a node can
 * reach makes no line, so it does not count.)
 */
export class Connections {
  #nodes;
  #peers = new Map();

  constructor(nodes) {
    this.#nodes = nodeUrls(nodes).map(comparable);
  }

  /** Whether the line changed anything. */
  read(line) {
    const added = /new peer connection added .*?\bdst_peer_id: (\d+)\b.*?\bremote_addr: Some\(Url \{ url: "([^"]*)"/.exec(line);
    if (added) {
      const [, id, remote] = added;
      const isNode = this.#peers.get(id) === "node" || this.#nodes.includes(comparable(remote));
      this.#peers.set(id, isNode ? "node" : "phone");
      return true;
    }
    const removed = /\bpeer removed peer_id=(\d+)/.exec(line);
    return removed ? this.#peers.delete(removed[1]) : false;
  }

  /** Whether any node is connected. */
  get node() {
    return [...this.#peers.values()].includes("node");
  }

  get phones() {
    return [...this.#peers.values()].filter((kind) => kind === "phone").length;
  }
}
