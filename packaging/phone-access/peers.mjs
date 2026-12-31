// Who is in the network, asked of easytier-core at its management port. The
// tool that does so (easytier-cli) is not bundled, since it is as big as
// easytier-core; what it says for two questions is little: a frame around
// protobuf messages, of which this reads the few fields the setup page shows.
// Field numbers are from easytier-proto/proto (common, api_instance) of 2.7.2.

import { connect } from "node:net";

const REQUEST = 8;
const RESPONSE = 9;
/** Its messages are a few KB; more is not easytier-core. */
const LIMIT = 4 * 1024 * 1024;

function varint(value) {
  const bytes = [];
  for (; value > 0x7f; value = Math.floor(value / 128)) bytes.push((value % 128) | 0x80);
  return Buffer.from([...bytes, value]);
}

/** Fields as [number, value]: a number, a text, or bytes. */
export function encode(...fields) {
  return Buffer.concat(fields.flatMap(([field, value]) => {
    if (typeof value === "number") return [varint(field * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(field * 8 + 2), varint(bytes.length), bytes];
  }));
}

/** A message's fields: every value of each, by number. */
export function decode(bytes) {
  const fields = new Map();
  let at = 0;
  const number = () => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      if (at >= bytes.length) throw new Error("a message ends early");
      const byte = bytes[at++];
      value += (byte & 0x7f) * shift;
      if (byte < 0x80) return value;
    }
  };
  const take = (size) => {
    if (at + size > bytes.length) throw new Error("a message ends early");
    return bytes.subarray(at, at += size);
  };
  while (at < bytes.length) {
    const tag = number();
    const kind = tag % 8;
    const value = kind === 0 ? number() : kind === 1 ? take(8) : kind === 2 ? take(number()) : kind === 5 ? take(4) : null;
    if (value === null) throw new Error(`a field of kind ${kind}`);
    const field = Math.floor(tag / 8);
    fields.set(field, [...(fields.get(field) ?? []), value]);
  }
  const last = (field) => fields.get(field)?.at(-1);
  return {
    all: (field) => fields.get(field) ?? [],
    number: (field) => last(field) ?? 0,
    text: (field) => String(last(field) ?? ""),
    message: (field) => decode(last(field) ?? Buffer.alloc(0)),
  };
}

/** One RpcPacket: its length, the header of a packet between peers (both sides are 1), and the message. */
export function frame(type, message) {
  const header = Buffer.alloc(20);
  header.writeUInt32LE(16 + message.length, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(1, 8);
  header[12] = type;
  header.writeUInt32LE(message.length, 16);
  return Buffer.concat([header, message]);
}

const NONE = 1;  // No compression, either way.
// Places in the service PeerManageRpc.
const LIST_PEER = 1;
const LIST_ROUTE = 3;

/** Asks PeerManageRpc about the only network there is. */
function ask(port, method, timeout) {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1", noDelay: true });
    const fail = (error) => {
      socket.destroy();
      reject(error);
    };
    socket.setTimeout(timeout, () => fail(new Error("easytier-core does not answer")));
    socket.on("error", fail);
    socket.on("close", () => reject(new Error("easytier-core closed the connection")));
    const descriptor = encode([2, "PeerManageRpc"], [3, "PeerManageRpc"], [4, method]);
    socket.write(frame(REQUEST, encode([1, 1], [2, 1], [3, 1], [4, descriptor], [5, encode([3, timeout])], [6, 1], [7, 1], [10, encode([1, NONE], [2, NONE])])));

    let received = Buffer.alloc(0);
    const pieces = [];
    socket.on("data", (data) => {
      try {
        received = Buffer.concat([received, data]);
        while (received.length >= 20) {
          const size = 4 + received.readUInt32LE(0);
          if (size > LIMIT || size < 20) throw new Error("not a packet of easytier-core");
          if (received.length < size) return;
          const packet = received.subarray(0, size);
          received = received.subarray(size);
          if (packet[12] !== RESPONSE) continue;
          // A long answer comes in pieces.
          const piece = decode(packet.subarray(20));
          pieces[piece.number(8)] = piece.all(5)[0] ?? Buffer.alloc(0);
          if (Object.keys(pieces).length < piece.number(7)) continue;
          const answer = decode(Buffer.concat(pieces));
          if (answer.all(2).length) throw new Error("easytier-core refused to answer");
          resolve(answer.message(1));
          return socket.destroy();
        }
      } catch (error) {
        fail(error);
      }
    });
  });
}

const dotted = (address) => [24, 16, 8, 0].map((shift) => (address >>> shift) & 0xff).join(".");
/** Null for what EasyTier has not measured yet. */
const milliseconds = (us) => (us > 0 ? Math.max(1, Math.round(us / 1000)) : null);

/**
 * The phones in the network, and the nodes this computer is connected to.
 * `nodeAt` finds a node by its URL. A phone comes directly, with `ms` for the
 * way there and back, or `via` a node: then EasyTier only guesses the time.
 */
export async function members(port, nodeAt, timeout = 1_500) {
  const [routes, peers] = await Promise.all([ask(port, LIST_ROUTE, timeout), ask(port, LIST_PEER, timeout)]);
  const connected = new Map();
  for (const peer of peers.all(1).map(decode)) {
    const connections = peer.all(2).map(decode).filter((connection) => !connection.number(10));  // Closed.
    if (!connections.length) continue;
    const measured = connections.map((connection) => connection.message(6).number(5)).filter(Boolean);
    connected.set(peer.number(1), {
      node: connections.map((connection) => nodeAt(connection.message(5).message(3).text(1))).find(Boolean),
      // EasyTier uses the fastest one.
      ms: milliseconds(measured.length ? Math.min(...measured) : 0),
    });
  }
  return {
    // Nodes have no address in the network.
    phones: routes.all(1).map(decode).filter((route) => route.all(2).length).map((route) => {
      const direct = route.number(4) === 1;
      return {
        address: dotted(route.message(2).message(1).number(1)),
        host: route.text(6),
        direct,
        ms: direct ? connected.get(route.number(1))?.ms ?? null : null,
        via: direct ? null : connected.get(route.number(3))?.node ?? null,
      };
    }),
    nodes: [...connected.values()].filter(({ node }) => node).map(({ node, ms }) => ({ name: node, ms })),
  };
}
