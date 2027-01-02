// The management port of easytier-core, for the tests of what asks it.
import { createServer } from "node:net";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { decode, encode, frame } = await jiti.import("./peers.ts");

/** One of a peer's connections: where to, and how long there and back. */
export const connection = (url, us, closed = 0) => encode([5, encode([3, encode([1, url])])], [6, encode([5, us])], [10, closed]);

/** A device of the network, `cost` steps away over the peer `next`. */
export const phone = (id, address, host, cost, next) =>
  encode([1, id], [2, encode([1, encode([1, address.split(".").reduce((all, part) => all * 256 + Number(part), 0)])], [2, 16])], [3, next], [4, cost], [6, host]);

/** The network's `routes` are phone()s, its `peers` [id, ...connections]. The answer comes in pieces, as a long one does. */
export function listen(port, network, refuse = false) {
  const server = createServer((socket) => socket.on("data", (data) => {
    const descriptor = decode(data.subarray(20)).message(4);
    if (descriptor.text(2) !== "PeerManageRpc" || data.readUInt32LE(0) !== data.length - 4) return socket.destroy();
    const list = descriptor.number(4) === 1 ? network.peers.map(([id, ...connections]) => encode([1, id], ...connections.map((one) => [2, one]))) : network.routes;
    const answer = refuse ? encode([2, encode([1, "no"])]) : encode([1, encode(...list.map((one) => [1, one]))]);
    const half = Math.floor(answer.length / 2);
    const pieces = [answer.subarray(0, half), answer.subarray(half)].map((body, index) => frame(9, encode([5, body], [7, 2], [8, index])));
    const all = Buffer.concat(pieces);
    // Not cut where a message ends.
    socket.write(all.subarray(0, 9));
    setTimeout(() => socket.write(all.subarray(9)), 5);
  }).on("error", () => {}));
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
