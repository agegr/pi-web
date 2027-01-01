import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";

import { connection, listen, phone } from "./peers.fake.mjs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { decode, encode, members } = await jiti.import("./peers.ts");

const nodeAt = (url) => ({ "tcp://a.example.com": "a.example.com", "udp://a.example.com": "a.example.com" })[url];

test("phones show with the way they come, nodes with the time to them", async () => {
  const name = "电话".repeat(200);
  const server = await listen(0, {
    peers: [[5, connection("tcp://a.example.com", 90_000), connection("udp://a.example.com", 35_400), connection("udp://a.example.com", 10, 1)],
      [4_000_000_000, connection("udp://192.0.2.1:4000", 300)], [8, connection("udp://192.0.2.2:4000", 9, 1)]],
    // The first is a node: it has no address in the network.
    routes: [encode([1, 5], [4, 1], [6, "PublicServer_a"]), phone(4_000_000_000, "10.177.1.2", name, 1, 4_000_000_000), phone(7, "10.177.170.254", "phone", 2, 5), phone(9, "10.177.3.4", "phone", 3, 99)],
  });
  try {
    assert.deepEqual(await members(server.address().port, nodeAt), {
      phones: [
        { address: "10.177.1.2", host: name, direct: true, ms: 1, via: null },
        { address: "10.177.170.254", host: "phone", direct: false, ms: null, via: "a.example.com" },
        { address: "10.177.3.4", host: "phone", direct: false, ms: null, via: null },
      ],
      nodes: [{ name: "a.example.com", ms: 35 }],
    });
  } finally { server.close(); }
});

test("whatever else is at the port is an error, not a wait", async () => {
  const refusing = await listen(0, { peers: [], routes: [] }, true);
  const { port } = refusing.address();
  await assert.rejects(members(port, nodeAt), /refused/);
  await new Promise((resolve) => refusing.close(resolve));
  await assert.rejects(members(port, nodeAt), /ECONNREFUSED/);
  for (const [says, expected] of [["HTTP/1.1 400 Bad Request\r\n\r\n", /not a packet/], [null, /does not answer/]]) {
    const server = createServer((socket) => { if (says) socket.write(says); }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    await assert.rejects(members(server.address().port, nodeAt, 200), expected);
    server.close();
  }
});

test("numbers and texts survive a message", () => {
  const message = decode(encode([1, 0], [2, 127], [3, 128], [4, 4_294_967_295], [16, "字"]));
  assert.deepEqual([1, 2, 3, 4].map((field) => message.number(field)), [0, 127, 128, 4_294_967_295]);
  assert.equal(message.text(16), "字");
  assert.throws(() => decode(Buffer.from([0x0a, 5, 1])), /ends early/);
});
