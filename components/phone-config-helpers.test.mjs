import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { aroundMarker, LINK_MARKER, megabytes, networkRows, passwordProblem } = await jiti.import("./phone-config-helpers.ts");

const texts = {
  phone: "Phone",
  direct: "Direct",
  relayed: "Relayed, slower",
  via: (name) => `Relayed by ${name}`,
  node: "Node",
  notConnected: "not connected",
};

test("lists phones before nodes, each with how it is reached", () => {
  const rows = networkRows(
    [
      { name: "Pixel", direct: true, ms: 12, via: null },
      { name: null, direct: false, ms: null, via: "b.xdde.de" },
      { name: "Galaxy", direct: false, ms: null, via: null },
      { name: "iPhone", direct: true, ms: null, via: null },
    ],
    [
      { name: "a.xdde.de", connected: true, ms: 40 },
      { name: "b.xdde.de", connected: false, ms: null },
    ],
    texts,
  );
  assert.deepEqual(rows, [
    { kind: "phone", name: "Pixel", way: "Direct · 12 ms" },
    { kind: "phone", name: "Phone", way: "Relayed by b.xdde.de" },
    { kind: "phone", name: "Galaxy", way: "Relayed, slower" },
    { kind: "phone", name: "iPhone", way: "Direct" },
    { kind: "node", name: "a.xdde.de", way: "Node · 40 ms" },
    { kind: "node", name: "b.xdde.de", way: "Node · not connected" },
  ]);
});

test("splits a sentence around the link it holds", () => {
  assert.deepEqual(aroundMarker(`Install ${LINK_MARKER} on your phone.`), ["Install ", " on your phone."]);
  assert.deepEqual(aroundMarker(`${LINK_MARKER}을(를) 설치하세요.`), ["", "을(를) 설치하세요."]);
  assert.deepEqual(aroundMarker("No link"), ["No link", ""]);
});

test("reads sizes in megabytes and checks a new password", () => {
  assert.equal(megabytes(31_457_280), "31.5");
  assert.equal(megabytes(0), "0.0");
  assert.equal(passwordProblem("short", "short"), "too-short");
  assert.equal(passwordProblem("long enough", "long enougH"), "mismatch");
  assert.equal(passwordProblem("long enough", "long enough"), null);
});
