import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  parseClaimMessage,
  parseToolCardMessage,
  readWebCardModule,
  recalledWebCards,
  rememberWebCards,
  resolveWebCards,
  WEB_CARD_CHANNEL,
  WEB_CLAIM_CHANNEL,
  WebPluginHost,
  webCardRoot,
} from "./web-plugins.ts";
import { parseWebCardFrameMessage, WEB_CARD_MAX_MESSAGE_CHARS, webCardShellHtml } from "./web-card-shell.ts";

function fakeBus() {
  const handlers = new Map();
  return {
    on(channel, handler) {
      handlers.set(channel, handler);
      return () => handlers.delete(channel);
    },
    emit(channel, data) {
      handlers.get(channel)?.(data);
    },
  };
}

test("the two messages are read strictly", () => {
  assert.deepEqual(parseToolCardMessage({ tool: "ask_user", entry: "./web/card.ts" }), { tool: "ask_user", entry: "./web/card.ts" });
  assert.equal(parseToolCardMessage({ tool: "ask user", entry: "./a.js" }), null);
  assert.equal(parseToolCardMessage({ tool: "ask_user", entry: "" }), null);
  assert.equal(parseToolCardMessage({ tool: "ask_user", entry: "a\0b.js" }), null);
  assert.equal(parseToolCardMessage("ask_user"), null);
  assert.deepEqual(parseClaimMessage({ toolCallId: "call-1" }), { toolCallId: "call-1" });
  assert.equal(parseClaimMessage({ toolCallId: "" }), null);
  assert.equal(parseClaimMessage(null), null);
});

test("a command's claim names its module and placement, and hands over its functions", () => {
  const props = () => ({ board: [] });
  const onMessage = () => {};
  assert.deepEqual(parseClaimMessage({ entry: "./web/board.ts" }), { entry: "./web/board.ts", placement: "float" });
  assert.deepEqual(
    parseClaimMessage({ entry: "./web/board.ts", placement: "panel", props, onMessage }),
    { entry: "./web/board.ts", placement: "panel", props, onMessage },
  );
  assert.equal(parseClaimMessage({ entry: "./web/board.ts", onConnect: onMessage }).onConnect, onMessage);
  // Anything not a function is left out; a placement pi-web does not know refuses the claim.
  assert.deepEqual(parseClaimMessage({ entry: "./a.js", props: { board: [] } }), { entry: "./a.js", placement: "float" });
  assert.equal(parseClaimMessage({ entry: "./a.js", placement: "sidebar" }), null);
  assert.equal(parseClaimMessage({ entry: "" }), null);
  // A tool call's id wins: that claim's card is the tool's.
  assert.deepEqual(parseClaimMessage({ toolCallId: "call-1", entry: "./a.js" }), { toolCallId: "call-1" });
});

test("the host keeps the last registration for a tool and hands claims on", () => {
  const bus = fakeBus();
  const host = new WebPluginHost(bus);
  bus.emit(WEB_CARD_CHANNEL, { tool: "ask_user", entry: "./old.js" });
  bus.emit(WEB_CARD_CHANNEL, { tool: "ask_user", entry: "./web/card.ts" });
  bus.emit(WEB_CARD_CHANNEL, { tool: "bad name", entry: "./x.js" });
  assert.deepEqual([...host.getRegistrations()], [["ask_user", "./web/card.ts"]]);

  const claims = [];
  bus.emit(WEB_CLAIM_CHANNEL, { toolCallId: "lost" });
  host.onClaim((claim) => claims.push(claim));
  bus.emit(WEB_CLAIM_CHANNEL, { toolCallId: "call-1" });
  bus.emit(WEB_CLAIM_CHANNEL, { entry: "./web/board.ts", placement: "panel" });
  bus.emit(WEB_CLAIM_CHANNEL, { nope: true });
  assert.deepEqual(claims, [{ toolCallId: "call-1" }, { entry: "./web/board.ts", placement: "panel" }]);
});

test("a card's root is its package, its folder, or its file's directory; never a synthetic path", () => {
  const noDirectories = () => false;
  assert.equal(
    webCardRoot({ path: "/pkgs/ask/src/index.ts", origin: "package", baseDir: "/pkgs/ask" }, noDirectories),
    "/pkgs/ask",
  );
  // A baseDir that does not hold the file is not trusted as its root.
  assert.equal(
    webCardRoot({ path: "/elsewhere/index.ts", origin: "package", baseDir: "/pkgs/ask" }, noDirectories),
    "/elsewhere",
  );
  // A single file in pi's shared extensions folder gets that folder only as its directory.
  assert.equal(
    webCardRoot({ path: "/home/u/.pi/agent/extensions/ask/index.ts", origin: "top-level", baseDir: "/home/u/.pi/agent" }, noDirectories),
    "/home/u/.pi/agent/extensions/ask",
  );
  assert.equal(webCardRoot({ path: "/x/ask", origin: "top-level" }, (path) => path === "/x/ask"), "/x/ask");
  assert.equal(webCardRoot({ path: "builtin:mcp", origin: "top-level" }), null);
  assert.equal(webCardRoot({ path: "<inline:pi-web>", origin: "top-level" }), null);
  assert.equal(webCardRoot({ path: "relative/index.ts" }), null);
  assert.equal(webCardRoot(undefined), null);
});

test("only registrations for the session's tools, inside their folders, with a module extension resolve", () => {
  const root = resolve("/pkgs/ask");
  const tools = [
    { name: "ask_user", sourceInfo: { path: join(root, "index.ts"), origin: "package", baseDir: root } },
    { name: "read", sourceInfo: { path: "builtin:read", origin: "top-level" } },
  ];
  const cards = resolveWebCards(new Map([
    ["ask_user", "./web/card.ts"],
    ["read", "./card.js"],
    ["missing", "./card.js"],
  ]), tools);
  assert.deepEqual([...cards.values()], [{ tool: "ask_user", root, entry: join(root, "web", "card.ts") }]);

  for (const entry of ["../other/card.js", "/etc/passwd.js", "./web/card.json", "./"]) {
    assert.equal(resolveWebCards(new Map([["ask_user", entry]]), tools).size, 0, entry);
  }
});

test("a folder's cards are remembered for sessions read without a runtime", () => {
  const card = { tool: "ask_user", root: "/pkgs/ask", entry: "/pkgs/ask/card.js" };
  rememberWebCards("/project", new Map([["ask_user", card]]));
  assert.deepEqual([...recalledWebCards("/project").keys()], ["ask_user"]);
  rememberWebCards("/project", new Map());
  assert.equal(recalledWebCards("/project").size, 0);
  assert.equal(recalledWebCards("/never").size, 0);
});

test("a module is read inside its real folder, with TypeScript's types stripped", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-card-module-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "ask");
  await mkdir(root);
  await writeFile(join(root, "card.ts"), "export default function card(c: { el: HTMLElement }): void { c.el.textContent = 'x'; }\n");
  await writeFile(join(root, "enum.ts"), "enum E { A }\nexport default function () { return E.A; }\n");
  await writeFile(join(dir, "outside.js"), "export default 1;\n");
  await symlink(join(dir, "outside.js"), join(root, "escape.js"));

  const loaded = readWebCardModule({ tool: "ask_user", root, entry: join(root, "card.ts") });
  assert.equal(loaded.ok, true);
  assert.doesNotMatch(loaded.code, /HTMLElement/);
  assert.match(loaded.code, /export default function card\(c\s*\)/);

  const escaped = readWebCardModule({ tool: "ask_user", root, entry: join(root, "escape.js") });
  assert.deepEqual(escaped, { ok: false, status: 404, error: "Card module not found" });

  const missing = readWebCardModule({ tool: "ask_user", root, entry: join(root, "missing.js") });
  assert.equal(missing.ok, false);

  // Only erasable syntax, as Node's own type stripping.
  const transformed = readWebCardModule({ tool: "ask_user", root, entry: join(root, "enum.ts") });
  assert.equal(transformed.ok, false);
  assert.equal(transformed.status, 422);
});

test("a frame's messages are checked before the page acts on them", () => {
  assert.deepEqual(parseWebCardFrameMessage({ type: "pi-web-card:ready" }), { type: "pi-web-card:ready" });
  assert.deepEqual(parseWebCardFrameMessage({ type: "pi-web-card:resize", height: 120.2 }), { type: "pi-web-card:resize", height: 121 });
  assert.equal(parseWebCardFrameMessage({ type: "pi-web-card:resize", height: "tall" }), null);
  assert.deepEqual(
    parseWebCardFrameMessage({ type: "pi-web-card:answer", value: { answers: ["B"] } }),
    { type: "pi-web-card:answer", value: { answers: ["B"] } },
  );
  assert.deepEqual(parseWebCardFrameMessage({ type: "pi-web-card:answer", cancelled: true }), { type: "pi-web-card:answer", cancelled: true });
  assert.equal(parseWebCardFrameMessage({ type: "pi-web-card:answer", value: "x".repeat(WEB_CARD_MAX_MESSAGE_CHARS) }), null);
  assert.deepEqual(
    parseWebCardFrameMessage({ type: "pi-web-card:message", message: { type: "play", cell: 4 } }),
    { type: "pi-web-card:message", message: { type: "play", cell: 4 } },
  );
  assert.equal(parseWebCardFrameMessage({ type: "pi-web-card:message" }), null, "a message must say something");
  assert.equal(parseWebCardFrameMessage({ type: "pi-web-card:message", message: "x".repeat(WEB_CARD_MAX_MESSAGE_CHARS) }), null);
  assert.deepEqual(parseWebCardFrameMessage({ type: "pi-web-card:connect" }), { type: "pi-web-card:connect" });
  assert.equal(parseWebCardFrameMessage({ type: "something-else" }), null);
  assert.equal(parseWebCardFrameMessage("pi-web-card:ready"), null);
});

test("the shell locks the frame down", () => {
  const html = webCardShellHtml();
  assert.match(html, /connect-src 'none'/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'unsafe-inline' blob:/);
  assert.doesNotMatch(html, /\(\?<[=!]/, "no RegExp lookbehind for old Safari");
  assert.match(webCardShellHtml({ fill: true }), /<html class="fill">/);
});
