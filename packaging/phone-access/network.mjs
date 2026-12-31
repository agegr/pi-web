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
 * networks named as newKey() does. A server may move behind its name. A name
 * changed here reaches phones with the Pi Web app that connect within the month
 * the computer stays at the former ones (loadNetwork); a phone with the EasyTier
 * app, or one that comes later, has to be set up again once none of its names
 * leads anywhere. Up to 0.26.1 the first two were etpub01 and etpub02 under
 * 665000.xyz, and nothing told phones of others: those two have to lead to the
 * same servers for as long as such phones are around.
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

/** Finds the node, as the user knows it, that EasyTier is connected to at a URL. */
export function nodeAt(network) {
  const names = new Map(nodesOf(network).flatMap((node) => nodeUrls([node]).map((url) => [comparable(url), node])));
  return (url) => names.get(comparable(url));
}

/** How long the computer stays at nodes it no longer uses. */
const FORMER_MS = 30 * 24 * 60 * 60_000;

/** The former nodes of a network that still count, by when they no longer do. */
function formerNodes(network, now) {
  const kept = Object.entries(network.formerNodes ?? {})
    .filter(([node, until]) => parseNode(node) === node && until > now && !nodesOf(network).includes(node));
  // Every change adds some, and each is a connection: the last ones do.
  return Object.fromEntries(kept.slice(-8));
}

/**
 * The network with other nodes, null for the default ones. A phone knows only
 * the nodes it was told of, so the computer stays at the former ones too: the
 * Pi Web app finds it there and gets the new ones (phoneSettings).
 */
export function withNodes(network, nodes, now = Date.now()) {
  const left = Object.fromEntries(nodesOf(network).map((node) => [node, now + FORMER_MS]));
  const changed = { ...network, nodes };
  return { ...changed, formerNodes: formerNodes({ ...changed, formerNodes: { ...network.formerNodes, ...left } }, now) };
}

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
 * `nodes` is null while they are the default; `formerNodes` is what
 * withNodes() leaves. `defaultNodes` are the default ones as of the last start:
 * another version's may differ, which is a change of nodes like the user's own.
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
  const { id, networkName, networkSecret, gatePort, gateKey } = kept;
  const list = (nodes) => (Array.isArray(nodes) ? parseNodes(nodes.join(" ")) : null);
  const nodes = list(kept.nodes);
  const network = withNodes({
    id: id ?? randomBytes(6).toString("hex"),
    ...(networkName && networkSecret ? { networkName, networkSecret } : newKey()),
    nodes: nodes ?? list(kept.defaultNodes),
    defaultNodes: DEFAULT_NODES,
    gatePort: gatePort ?? null,
    gateKey: gateKey ?? newGateKey(),
    formerNodes: kept.formerNodes,
  }, nodes);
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

const common = (network, nodes = nodesOf(network)) => `peer = [${nodeUrls(nodes).map((url) => `{ uri = ${quote(url)} }`).join(", ")}]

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

${common(network, [...nodesOf(network), ...Object.keys(network.formerNodes ?? {})])}
[flags]
no_tun = true
private_mode = true
relay_network_whitelist = ""
`;
}

/**
 * EasyTier's flags on a phone. Over QUIC, since EasyTier's own TCP has 16 KB on
 * the way at most: about 1 Mbit/s for a connection at 110 ms. The computer's
 * side takes it as it is.
 */
const PHONE_FLAGS = { enable_quic_proxy: true };

/** Short enough for the code. */
const shortName = (computer) => [...computer.trim()].slice(0, 40).join("");

/**
 * What the Pi Web app asks for whenever it has connected, and uses from its next
 * connection on, so that a change here needs no new app and no scan. The flags
 * are as in EasyTier's configuration; the app keeps to itself the ones that
 * its safety rests on (Pairing.parse()). Not the key: this computer's other users
 * reach the port that answers, and the file with the key is private.
 */
export const phoneSettings = (network, computer) => ({ name: shortName(computer), nodes: nodesOf(network), flags: PHONE_FLAGS });

/**
 * What the Pi Web app scans, read by Pairing.parse() in pi-web-android. Short,
 * since a dense code is hard to scan: how to connect is the app's to know.
 * `pin` is how it knows this computer from another device with the network's
 * key, and `login` signs the phone in (login.mjs). `piweb` is the version of all
 * this: raise it with a change that released apps cannot read, and with it
 * Pairing.VERSION there, so that they ask for an update.
 */
export function phoneCode(network, { port, computer, login }) {
  const { name, nodes } = phoneSettings(network, computer);
  return JSON.stringify({ piweb: 2, id: network.id, name, network: network.networkName, key: network.networkSecret, port: Number(port), gate: network.gatePort, pin: gatePin(network.gateKey), nodes, login });
}

/**
 * The phone opens Pi Web at its own 127.0.0.1, which browsers treat as secure
 * without a certificate: that is what lets it install Pi Web as an app. The
 * port is the same on both sides, as Pi Web's Host check and the page expect.
 * Nothing comes in the other way: the whitelists keep other devices of the
 * network from what listens on the phone.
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
${Object.entries(PHONE_FLAGS).map(([name, value]) => `${name} = ${quote(value)}\n`).join("")}`;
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
  return { port, args: ["-c", "-", "--rpc-portal", `127.0.0.1:${port}`] };
}
