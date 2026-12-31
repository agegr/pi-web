import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, ReadStream, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { searchSessionContents } = await jiti.import("./session-search.ts");

// Canonical definition: SIDE_BOUNDARY_MESSAGE_TYPE in lib/session-family.ts.
const SIDE_BOUNDARY_MESSAGE_TYPE = "pi-web:side-boundary";

function fixture(t, entries, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  writeFileSync(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  return { id: "session", path, cwd: dir, created: "2026-01-01", modified: "2026-01-01", firstMessage: "first", messageCount: entries.length, ...overrides };
}

function message(role, content) {
  return { type: "message", message: { role, content } };
}

test("finds one literal, case-insensitive snippet per session, newest first", async (t) => {
  const older = fixture(t, [{ ...message("user", "before NEEDLE after"), id: "matched-entry" }, message("user", "needle again")], { id: "older" });
  const newer = fixture(t, [message("assistant", [{ type: "text", text: "another needle" }])], { id: "newer", modified: "2026-02-01" });
  const result = await searchSessionContents([older, newer], " needle ");
  assert.deepEqual(result.results.map(({ session }) => session.id), ["newer", "older"]);
  assert.deepEqual(result.results[1], { session: older, entryId: "matched-entry", blockIndex: 0, before: "before ", match: "NEEDLE", after: " after" });
  assert.equal(result.truncated, false);

  const literal = fixture(t, [message("user", "a".repeat(40) + "!"), message("user", "literal (a+)+$ and [test].*")]);
  assert.equal((await searchSessionContents([literal], "(a+)+$")).results[0].match, "(a+)+$");
  assert.equal((await searchSessionContents([literal], "[test].*")).results[0].match, "[test].*");
});

test("falls back to the displayed session title when no message matches", async (t) => {
  const renamed = fixture(t, [message("user", "unrelated body")], { id: "renamed", name: "Weekly Planning" });
  const generated = fixture(t, [message("user", "unrelated body")], { id: "generated", name: "Generated Project Summary" });
  const unnamed = fixture(t, [message("user", "unrelated body")], { id: "unnamed", firstMessage: "First Prompt Title" });

  const renamedResult = (await searchSessionContents([renamed], "planning")).results[0];
  assert.deepEqual(renamedResult, {
    session: renamed, blockIndex: 0, titleMatch: true,
    before: "Weekly ", match: "Planning", after: "", // no entryId: opening the session must not jump to a message
  });
  assert.equal((await searchSessionContents([generated], "project summary")).results[0].titleMatch, true);
  assert.equal((await searchSessionContents([unnamed], "prompt title")).results[0].titleMatch, true);
  assert.deepEqual((await searchSessionContents([renamed], "first prompt title")).results, []);
  const both = fixture(t, [{ ...message("user", "Weekly Planning in the body"), id: "body-entry" }], { name: "Weekly Planning" });
  const bodyResult = (await searchSessionContents([both], "planning")).results;
  assert.equal(bodyResult.length, 1);
  assert.equal(bodyResult[0].entryId, "body-entry");
  assert.equal(bodyResult[0].titleMatch, undefined);
  assert.equal((await searchSessionContents([both], "body")).results[0].entryId, "body-entry");
});

test("identifies the matching text block across thinking, tools and multiple text blocks", async (t) => {
  const session = fixture(t, [message("assistant", [
    { type: "thinking", thinking: "pi-cwd-spark" },
    { type: "text", text: "earlier text" },
    { type: "toolCall", name: "read", arguments: {} },
    { type: "text", text: "正文 pi-cwd-spark" },
    { type: "text", text: "later text" },
  ])]);
  assert.equal((await searchSessionContents([session], "pi-cwd-spark")).results[0].blockIndex, 3);
  assert.equal((await searchSessionContents([session], "earlier text")).results[0].blockIndex, 1);
  assert.equal((await searchSessionContents([session], "later text")).results[0].blockIndex, 4);
  assert.equal((await searchSessionContents([session], "spark\nlater")).results[0].blockIndex, 3);
});

test("searches historical text, excluding tools, thinking, images, summaries and transient sessions", async (t) => {
  const hidden = fixture(t, [
    message("toolResult", "needle"),
    message("assistant", [{ type: "thinking", thinking: "needle" }, { type: "toolCall", arguments: { text: "needle" } }, { type: "image", data: "needle" }]),
    { type: "compaction", summary: "needle" },
    { type: "custom", data: "needle" },
    message("user", null),
    null,
  ]);
  assert.deepEqual((await searchSessionContents([hidden], "needle")).results, []);
  const history = fixture(t, [message("user", "needle before compaction"), { type: "compaction", summary: "summary" }, message("user", "current")]);
  assert.equal((await searchSessionContents([history], "needle")).results.length, 1);
  assert.deepEqual((await searchSessionContents([{ ...history, transient: true }], "needle")).results, []);
});

test("keeps Unicode offsets correct and bounds snippets around the actual match", async (t) => {
  const session = fixture(t, [message("user", `${"x".repeat(200)}\n\u0130 中文 NEEDLE \n${"y".repeat(200)}`)]);
  const result = await searchSessionContents([session], "needle");
  assert.equal(result.results[0].match, "NEEDLE");
  assert.ok(result.results[0].before.startsWith("..."));
  assert.ok(result.results[0].after.endsWith("..."));
  assert.ok(result.results[0].before.length <= 83);
  assert.doesNotMatch(result.results[0].before, /\n/);
  assert.equal((await searchSessionContents([session], "中文")).results[0].match, "中文");
});

test("skips malformed lines and reports unreadable content as incomplete", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  const missing = { ...session, id: "missing", path: join(session.cwd, "missing.jsonl") };
  const result = await searchSessionContents([missing, session], "needle");
  assert.equal(result.results.length, 1);
  assert.equal(result.truncated, true);
  writeFileSync(session.path, `invalid\n${JSON.stringify(message("user", "needle"))}\n{"type":`);
  assert.equal((await searchSessionContents([session], "needle")).results.length, 1);
});

test("searches the words beside an image, and image lines leave the search complete", async (t) => {
  // An image makes its line megabytes long, whatever the message says beside it.
  const image = { type: "image", mimeType: "image/png", data: "A".repeat(3 * 1024 * 1024) };
  const session = fixture(t, [
    { ...message("user", [image, { type: "text", text: "what does this screenshot show" }]), id: "with-image" },
    message("toolResult", [{ type: "text", text: "tool output" }, image]),
    message("assistant", "an answer"),
  ]);
  const { results, truncated } = await searchSessionContents([session], "screenshot");
  assert.deepEqual(results.map(({ entryId, blockIndex, match }) => [entryId, blockIndex, match]), [["with-image", 1, "screenshot"]]);
  assert.equal(truncated, false);
  assert.deepEqual(await searchSessionContents([session], "absent"), { results: [], truncated: false });
  assert.deepEqual(await searchSessionContents([session], "tool output"), { results: [], truncated: false });
});

test("handles empty, oversized and cancelled queries without reading a session", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  assert.deepEqual(await searchSessionContents([session], "  "), { results: [], truncated: false });
  await assert.rejects(searchSessionContents([session], "x".repeat(201)), RangeError);
  assert.deepEqual(await searchSessionContents([session], "needle", AbortSignal.abort()), { results: [], truncated: true });
});

// Track actual stream starts rather than inferring concurrency from elapsed time.
function observeReads(t, onOpen) {
  const proto = ReadStream.prototype;
  const key = Symbol.asyncIterator;
  const original = Object.getOwnPropertyDescriptor(proto, key);
  const iterate = proto[key];
  Object.defineProperty(proto, key, {
    configurable: true,
    value() {
      const source = iterate.call(this);
      return onOpen(this.path, this, source) ?? source;
    },
  });
  t.after(() => {
    if (original) Object.defineProperty(proto, key, original);
    else delete proto[key];
  });
}

test("cold reads overlap but hits stay newest first and stop at the last available slot", async (t) => {
  const sessions = Array.from({ length: 35 }, (_, i) => fixture(t, [message("user", "needle")], {
    id: String(i), modified: new Date(1700000000000 - i * 1000).toISOString(),
  }));
  const opened = [];
  let startedBeforeData = 0;
  observeReads(t, (path, stream) => {
    stream.once("readable", () => { startedBeforeData ||= opened.length; });
    opened.push(path);
  });
  const result = await searchSessionContents([...sessions].reverse(), "needle");
  assert.deepEqual(result.results.map((hit) => hit.session.id), sessions.slice(0, 30).map((s) => s.id));
  assert.equal(result.truncated, true);
  assert.equal(startedBeforeData, 4);
  assert.equal(opened.length, 30);
  assert.deepEqual(new Set(opened), new Set(sessions.slice(0, 30).map((s) => s.path)));
});

test("aborting an in-flight batch does not start the rest of the catalogue", async (t) => {
  const sessions = Array.from({ length: 12 }, (_, i) => fixture(t, [message("user", "needle")], { id: String(i) }));
  const controller = new AbortController();
  let opened = 0;
  observeReads(t, (_, stream) => {
    opened++;
    stream.once("readable", () => controller.abort());
  });
  const result = await searchSessionContents(sessions, "absent", controller.signal);
  assert.equal(result.truncated, true);
  assert.ok(opened > 0 && opened <= 4, `opened ${opened} files`);
});

test("a large transcript runs alone between two groups of small files", async (t) => {
  const sessions = ["one", "x".repeat(2 * 1024 * 1024), "three", "four"].map((text, i) =>
    fixture(t, [message("user", text)], { id: String(i) }));
  const reading = new Set();
  const opened = [];
  const large = sessions[1].path;
  observeReads(t, (path, stream) => {
    opened.push([path === large, reading.has(large), reading.size]);
    reading.add(path);
    stream.once("end", () => reading.delete(path));
  });
  assert.deepEqual(await searchSessionContents(sessions, "absent"), { results: [], truncated: false });
  assert.deepEqual(opened, [[false, false, 0], [true, false, 0], [false, false, 0], [false, false, 1]]);
  assert.equal(reading.size, 0);
});

test("a delayed batch cannot replace another search's newer cached transcript", async (t) => {
  const slow = fixture(t, [message("user", "slow")], { id: "slow" });
  const changed = fixture(t, [message("user", "old")], { id: "changed" });
  const sessions = [slow, changed];
  const gate = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let delay = true;
  observeReads(t, (path, stream, source) => {
    if (path === changed.path) stream.once("close", finished.resolve);
    if (path !== slow.path || !delay) return source;
    delay = false;
    return (async function* () { await gate.promise; yield* source; })();
  });
  const first = searchSessionContents(sessions, "absent");
  try {
    await Promise.race([finished.promise, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error("reads did not overlap")), 3000);
      t.after(() => clearTimeout(timer));
    })]);
    writeFileSync(changed.path, JSON.stringify(message("user", "new value")) + "\n");
    const stamp = 1_600_000_000;
    utimesSync(changed.path, stamp, stamp);
    await searchSessionContents(sessions, "absent");
    // Same stamp and size, so only the newer cache can still supply "new value".
    writeFileSync(changed.path, JSON.stringify(message("user", "alt value")) + "\n");
    utimesSync(changed.path, stamp, stamp);
  } finally {
    gate.resolve();
    await first;
  }
  assert.equal((await searchSessionContents(sessions, "new value")).results.length, 1);
});

test("bounds bytes read from a single file and reports the unsearched remainder", async (t) => {
  const session = fixture(t, []);
  writeFileSync(session.path, " ".repeat(64 * 1024 * 1024) + "\n" + JSON.stringify(message("user", "needle")));
  assert.deepEqual(await searchSessionContents([session], "needle"), { results: [], truncated: true });
});

test("checks the deadline inside the final file, before the matching line", async (t) => {
  const session = fixture(t, [message("user", "no match"), message("user", "needle")]);
  let ticks = 0;
  t.mock.method(Date, "now", () => ++ticks <= 3 ? 0 : 11_000);
  assert.deepEqual(await searchSessionContents([session], "needle"), { results: [], truncated: true });
});

test("searches every listed session and reports the result cap", async (t) => {
  const session = fixture(t, [message("user", "needle")]);
  const sessions = Array.from({ length: 501 }, (_, index) => ({ ...session, id: String(index) }));
  assert.deepEqual(await searchSessionContents(sessions, "absent"), { results: [], truncated: false });
  const oldest = fixture(t, [message("user", "only the oldest says haystack")], { id: "oldest", modified: "2020-01-01" });
  const reached = await searchSessionContents([...sessions, oldest], "haystack");
  assert.deepEqual(reached.results.map(({ session: hit }) => hit.id), ["oldest"]);
  assert.equal(reached.truncated, false);
  const capped = await searchSessionContents(sessions, "needle");
  assert.equal(capped.results.length, 30);
  assert.equal(capped.truncated, true);
  assert.equal((await searchSessionContents(sessions.slice(0, 30), "needle")).truncated, false);
});

test("past the newest 500 sessions, a full cache ends the search", async (t) => {
  // The newest session leaves room in the cache for less than `late` holds. `late` is
  // still read, since a search has to read a session to know its size; the one after it
  // would be read again on every keystroke, so it is not.
  const big = fixture(t, [message("user", "x".repeat(30 * 1024 * 1024))], { id: "big", modified: "2026-03-01" });
  const small = fixture(t, [message("user", "filler")]);
  const fill = (count) => Array.from({ length: count }, (_, index) => ({ ...small, id: `fill-${index}`, modified: "2026-02-01" }));
  const late = fixture(t, [message("user", "y".repeat(4 * 1024 * 1024))], { id: "late", modified: "2025-02-01" });
  const last = fixture(t, [message("user", "needle")], { id: "last", modified: "2025-01-01" });

  assert.deepEqual(await searchSessionContents([big, ...fill(499), late, last], "needle"), { results: [], truncated: true });
  // Nothing is left out when the session that did not fit is the oldest one.
  assert.equal((await searchSessionContents([big, ...fill(499), late], "absent")).truncated, false);
  // Among the newest 500 a session is searched whether or not the cache keeps it.
  const within = await searchSessionContents([big, ...fill(497), late, last], "needle");
  assert.deepEqual(within.results.map(({ session: hit }) => hit.id), ["last"]);
});

test("a session among the newest 500 that does not fit leaves older ones searched", async (t) => {
  // `wide` cannot sit beside `big`, but it is one of the newest 500, which are read every
  // time anyway: the small sessions past them still fit, so they are searched.
  const big = fixture(t, [message("user", "x".repeat(15 * 1024 * 1024))], { id: "big", modified: "2026-03-01" });
  const wide = fixture(t, [message("user", "y".repeat(20 * 1024 * 1024))], { id: "wide", modified: "2026-02-15" });
  const small = fixture(t, [message("user", "filler")]);
  const fill = Array.from({ length: 510 }, (_, index) => ({ ...small, id: `fill-${index}`, modified: "2026-02-01" }));
  const last = fixture(t, [message("user", "needle")], { id: "last", modified: "2025-01-01" });
  for (let round = 0; round < 2; round++) {
    const reached = await searchSessionContents([big, wide, ...fill, last], "needle");
    assert.deepEqual(reached.results.map(({ session: hit }) => hit.id), ["last"]);
    assert.equal(reached.truncated, false);
  }
});

test("requires every space-separated term somewhere in the session, in any order", async (t) => {
  const apart = fixture(t, [{ ...message("user", "alpha appears first"), id: "first" }, { ...message("assistant", "then BETA later"), id: "second" }]);
  const result = (await searchSessionContents([apart], "alpha beta")).results[0];
  assert.equal(result.entryId, "first"); // the row shows the first term's first hit
  assert.equal(result.match, "alpha");
  assert.equal((await searchSessionContents([apart], "beta  alpha")).results[0].entryId, "second");
  assert.equal((await searchSessionContents([apart], "\talpha　beta ")).results.length, 1);
  assert.deepEqual((await searchSessionContents([apart], "alpha gamma")).results, []);
  // The first term's hit may come after the other terms'.
  assert.equal((await searchSessionContents([apart], "later alpha")).results[0].entryId, "second");

  const chinese = fixture(t, [message("user", "第一步是部署"), message("assistant", "第二步是上线")]);
  assert.equal((await searchSessionContents([chinese], "部署 上线")).results[0].match, "部署");
  assert.deepEqual((await searchSessionContents([chinese], "部署 回滚")).results, []);

  const many = fixture(t, [message("user", "a b c d"), message("user", "e f g h"), message("user", "i j k")]);
  assert.equal((await searchSessionContents([many], "a b c d e f g h i j k")).results.length, 1);
  assert.deepEqual((await searchSessionContents([many], "a b c d e f g h i j k l")).results, []);
});

test("keeps a quoted phrase together and every term literal", async (t) => {
  const session = fixture(t, [message("user", 'alpha comes before beta, then "alpha beta" and foo"bar with C++ foo(bar), an empty "" pair')]);
  const apart = fixture(t, [message("user", "alpha comes before beta")]);
  assert.equal((await searchSessionContents([session], '"alpha beta"')).results[0].match, "alpha beta");
  assert.deepEqual((await searchSessionContents([apart], '"alpha beta"')).results, []);
  assert.equal((await searchSessionContents([apart], '"alpha beta')).results.length, 0); // unclosed: reads to the end
  assert.equal((await searchSessionContents([apart], 'before "alpha')).results[0].match, "before");
  assert.equal((await searchSessionContents([session], 'foo"bar')).results[0].match, 'foo"bar');
  assert.equal((await searchSessionContents([session], 'C++ "" foo(bar)')).results[0].match, "C++");
  assert.equal((await searchSessionContents([session], '""')).results[0].match, '""');
  assert.deepEqual((await searchSessionContents([apart], "a.c")).results, []);
});

test("needs every term in the title for a title hit", async (t) => {
  const session = fixture(t, [message("user", "the body mentions planning")], { name: "Weekly Planning Notes" });
  assert.deepEqual((await searchSessionContents([session], "notes weekly")).results[0], {
    session, blockIndex: 0, titleMatch: true, before: "Weekly Planning ", match: "Notes", after: "",
  });
  assert.deepEqual((await searchSessionContents([session], "weekly body")).results, []);
});

test("still finds every session the whole query matched as one string", async (t) => {
  const words = ["alpha", "beta", "gamma", "delta", "echo"];
  let seed = 7;
  const pick = () => words[(seed = (seed * 48271) % 2147483647) % words.length];
  for (let round = 0; round < 50; round++) {
    const texts = Array.from({ length: 3 }, () => Array.from({ length: 4 }, pick).join(" "));
    const session = fixture(t, texts.map((text) => message("user", text)), { name: `${pick()} ${pick()}` });
    const query = `${pick()} ${pick()}`;
    if (![...texts, session.name].some((text) => text.includes(query))) continue;
    assert.equal((await searchSessionContents([session], query)).results.length, 1, `${query} in ${texts.join(" | ")}`);
  }
});

function sideBoundary(id = "side-boundary-1") {
  return { type: "custom_message", customType: SIDE_BOUNDARY_MESSAGE_TYPE, content: "boundary boilerplate zebraquilt", display: false, id, parentId: null, timestamp: "2026-01-01T00:00:00.000Z" };
}

function sideSession(t, ownMessages, overrides = {}) {
  return fixture(t, [
    { type: "custom", customType: "pi-web:side", data: { version: 1, parentSessionId: "parent", createdAt: "2026-01-01T00:00:00.000Z" }, id: "side-meta-1", parentId: null, timestamp: "2026-01-01T00:00:00.000Z" },
    { ...message("user", "inherited parent words alphainherit"), id: "inherited" },
    sideBoundary(),
    ...ownMessages,
  ], { relation: { kind: "side", parentSessionId: "parent" }, ...overrides });
}

test("searches only what a side chat added after its boundary", async (t) => {
  const parent = fixture(t, [{ ...message("user", "inherited parent words alphainherit"), id: "parent-msg" }], { id: "parent" });
  const side = sideSession(t, [{ ...message("user", "side own words betaown"), id: "own-msg" }], { id: "side" });

  // Inherited text stays searchable in the parent, never again in the side chat.
  assert.deepEqual((await searchSessionContents([parent, side], "alphainherit")).results.map((r) => r.session.id), ["parent"]);
  // The side chat's own text is found, pointing at its own message.
  const own = await searchSessionContents([parent, side], "betaown");
  assert.deepEqual(own.results.map((r) => r.session.id), ["side"]);
  assert.equal(own.results[0].entryId, "own-msg");
  // One term inherited and one term own is no hit for either row.
  assert.deepEqual((await searchSessionContents([parent, side], "alphainherit betaown")).results, []);
  // The boundary boilerplate itself is never a hit.
  assert.deepEqual((await searchSessionContents([parent, side], "zebraquilt")).results, []);
});

test("a side chat's title fallback uses its own name, not the inherited first message", async (t) => {
  const parent = fixture(t, [message("user", "inherited parent words alphainherit")], { id: "parent" });
  const side = sideSession(t, [{ ...message("user", "something unrelated"), id: "own-msg" }],
    { id: "side", name: "Own Side Title", firstMessage: "inherited parent words alphainherit" });
  const ownTitle = await searchSessionContents([parent, side], "own side title");
  assert.equal(ownTitle.results.length, 1);
  assert.equal(ownTitle.results[0].titleMatch, true);
  assert.deepEqual((await searchSessionContents([parent, side], "alphainherit")).results.map((r) => r.session.id), ["parent"]);
});

test("a side chat without a boundary contributes nothing, not even its name", async (t) => {
  const parent = fixture(t, [{ ...message("user", "inherited parent words alphainherit"), id: "parent-msg" }], { id: "parent" });
  const broken = fixture(t, [{ ...message("user", "inherited parent words alphainherit"), id: "inherited" }],
    { id: "broken-side", name: "Cache sizing", relation: { kind: "side", parentSessionId: "parent" } });
  assert.deepEqual((await searchSessionContents([parent, broken], "alphainherit")).results.map((r) => r.session.id), ["parent"]);
  // Its own name cannot stand in for a body it never wrote.
  assert.deepEqual((await searchSessionContents([parent, broken], "cache sizing")).results, []);
});

test("an unnamed side chat's placeholder name is not searched", async (t) => {
  const parent = fixture(t, [message("user", "unrelated")], { id: "parent" });
  const side = sideSession(t, [message("user", "something unrelated")], { id: "side", name: "Side chat" });
  assert.deepEqual((await searchSessionContents([parent, side], "side chat")).results, []);
});

test("a side chat whose parent is gone is not returned", async (t) => {
  // The sidebar folds side chats into their parent's row; an orphan has none, so a
  // hit could not be opened.
  const orphan = sideSession(t, [message("user", "orphan own words gammaorphan")], { id: "orphan", relation: { kind: "side", parentSessionId: "gone" } });
  assert.deepEqual((await searchSessionContents([orphan], "gammaorphan")).results, []);
  const parent = fixture(t, [message("user", "unrelated")], { id: "parent" });
  const side = sideSession(t, [message("user", "orphan own words gammaorphan")], { id: "side" });
  assert.deepEqual((await searchSessionContents([parent, side], "gammaorphan")).results.map((r) => r.session.id), ["side"]);
});

test("an inherited line that only mentions the boundary type does not open the side chat's own part", async (t) => {
  // Lines before the boundary are skipped unparsed unless they hold the type's
  // text: pasted into a message, or in another extension's message, it must not
  // pass for the boundary and bring the inherited history in.
  const mention = `the marker is ${SIDE_BOUNDARY_MESSAGE_TYPE} deltamention`;
  const parent = fixture(t, [{ ...message("user", mention), id: "parent-msg" }], { id: "parent" });
  const side = fixture(t, [
    { type: "custom", customType: "pi-web:side", data: { version: 1, parentSessionId: "parent", createdAt: "2026-01-01T00:00:00.000Z" }, id: "side-meta-1", parentId: null },
    { ...message("user", mention), id: "inherited" },
    { type: "custom_message", customType: "other-extension", content: `${SIDE_BOUNDARY_MESSAGE_TYPE} deltamention`, display: true, id: "other" },
    { ...message("assistant", "inherited answer epsiloninherit"), id: "inherited-answer" },
    sideBoundary(),
    { ...message("user", "own words zetaown"), id: "own-msg" },
  ], { id: "side", relation: { kind: "side", parentSessionId: "parent" } });

  assert.deepEqual((await searchSessionContents([parent, side], "deltamention")).results.map((r) => r.session.id), ["parent"]);
  assert.deepEqual((await searchSessionContents([parent, side], "epsiloninherit")).results, []);
  const own = await searchSessionContents([parent, side], "zetaown");
  assert.deepEqual(own.results.map((r) => [r.session.id, r.entryId]), [["side", "own-msg"]]);
  assert.equal(own.truncated, false);
});

test("serves the same result from the cache as from a fresh read", async (t) => {
  const session = fixture(t, [
    { ...message("assistant", [{ type: "text", text: "filler" }, { type: "text", text: "alpha in the second block" }]), id: "entry-alpha" },
    message("user", "beta in another message"),
  ]);
  // A read that stops at a hit is kept as far as it got: the first message ends this scan,
  // and the next query has to read on to the second one. These run before any other
  // query, while nothing is cached yet.
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 1);
  assert.equal((await searchSessionContents([session], "beta")).results.length, 1);

  const cold = await searchSessionContents([session], "alpha beta");
  assert.equal(cold.results.length, 1);
  assert.equal(cold.results[0].entryId, "entry-alpha");
  assert.equal(cold.results[0].blockIndex, 1);

  // Only a query with no hit reads to the end.
  assert.equal((await searchSessionContents([session], "absent")).results.length, 0);
  assert.deepEqual(await searchSessionContents([session], "alpha beta"), cold);
});

test("rereads a session after the file grows", async (t) => {
  const session = fixture(t, [message("user", "alpha first")]);
  await searchSessionContents([session], "absent");
  appendFileSync(session.path, `${JSON.stringify(message("user", "beta appended"))}\n`);
  const grown = await searchSessionContents([session], "beta appended");
  assert.deepEqual(grown.results.map(({ session: hit }) => hit.id), ["session"]);
});

/** Rewrites a session's first message in place, in as many bytes: only a second read of it can tell. */
function swapFirstMessage(session, from, to) {
  assert.equal(from.length, to.length);
  const { atimeMs, mtimeMs } = statSync(session.path);
  const text = readFileSync(session.path, "utf8");
  assert.ok(text.includes(from));
  writeFileSync(session.path, text.replace(from, to));
  utimesSync(session.path, atimeMs / 1000, mtimeMs / 1000);
}

// Longer than the bytes compared before a read goes on, so a swap above it goes unseen.
const FILLER = message("assistant", "filler ".repeat(200));

test("a search that stopped at a hit is read on from there, not from the start", async (t) => {
  const session = fixture(t, [message("user", "alpha one"), FILLER, { ...message("user", "gamma three"), id: "third" }]);
  utimesSync(session.path, 1_600_000_000.5, 1_600_000_000.5);
  assert.equal((await searchSessionContents([session], "filler")).results.length, 1);
  swapFirstMessage(session, "alpha one", "delta two");
  assert.equal((await searchSessionContents([session], "gamma")).results[0].entryId, "third");
  assert.equal((await searchSessionContents([session], "alpha one")).results.length, 1);
  assert.equal((await searchSessionContents([session], "delta two")).results.length, 0);
});

test("a session that was appended to is read on from its old end", async (t) => {
  const session = fixture(t, [message("user", "alpha one"), FILLER]);
  await searchSessionContents([session], "absent");
  swapFirstMessage(session, "alpha one", "delta two");
  for (const word of ["epsilon", "zeta"]) {
    appendFileSync(session.path, `${JSON.stringify({ ...message("user", `${word} appended`), id: word })}\n`);
    assert.equal((await searchSessionContents([session], `${word} appended`)).results[0].entryId, word);
  }
  assert.equal((await searchSessionContents([session], "alpha one")).results.length, 1);
  assert.equal((await searchSessionContents([session], "epsilon zeta")).results[0].entryId, "epsilon");
});

test("a replacement with the same size and mtime invalidates the cached session", async (t) => {
  const session = fixture(t, [message("user", "alpha")]);
  const replacement = `${session.path}.new`;
  writeFileSync(replacement, `${JSON.stringify(message("user", "delta"))}\n`);
  const time = new Date("2026-01-01T00:00:00Z");
  utimesSync(session.path, time, time);
  utimesSync(replacement, time, time);
  if (statSync(session.path).ino === statSync(replacement).ino) return t.skip("No distinct file IDs");

  // Read to EOF so the stream is closed before replacing the file on Windows.
  await searchSessionContents([session], "absent");
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 1);
  renameSync(replacement, session.path);
  assert.equal((await searchSessionContents([session], "alpha")).results.length, 0);
  assert.equal((await searchSessionContents([session], "delta")).results.length, 1);
});

test("a larger file that is not the old one plus more is read again from the start", async (t) => {
  const lines = (...texts) => texts.map((text) => `${JSON.stringify(message("user", text))}\n`).join("");
  const rewritten = fixture(t, [message("user", "alpha one"), FILLER]);
  await searchSessionContents([rewritten], "absent");
  writeFileSync(rewritten.path, lines("delta two, longer than before", "x".repeat(4_000)));
  assert.equal((await searchSessionContents([rewritten], "delta two")).results.length, 1);
  assert.equal((await searchSessionContents([rewritten], "alpha one")).results.length, 0);

  // Another file under the same name, with the very bytes the old one had before its end.
  const replaced = fixture(t, [message("user", "alpha one"), FILLER]);
  await searchSessionContents([replaced], "absent");
  writeFileSync(`${replaced.path}.new`, `${lines("delta two")}${JSON.stringify(FILLER)}\n${lines("more")}`);
  renameSync(`${replaced.path}.new`, replaced.path);
  assert.equal((await searchSessionContents([replaced], "delta two")).results.length, 1);
  assert.equal((await searchSessionContents([replaced], "alpha one")).results.length, 0);
});

test("a last line without its newline is searched, and once whole it is read again", async (t) => {
  const session = fixture(t, [message("user", "alpha one")]);
  const line = JSON.stringify({ ...message("user", "beta half written"), id: "beta" });
  appendFileSync(session.path, line.slice(0, 40));
  assert.deepEqual(await searchSessionContents([session], "beta"), { results: [], truncated: false });
  appendFileSync(session.path, line.slice(40));
  assert.equal((await searchSessionContents([session], "beta half")).results[0].entryId, "beta");
  appendFileSync(session.path, `\n${JSON.stringify({ ...message("user", "gamma after"), id: "gamma" })}\n`);
  assert.equal((await searchSessionContents([session], "beta gamma")).results[0].entryId, "beta");
});

test("a line separator inside a message does not end its line", async (t) => {
  // JSON.stringify writes U+2028 as it is, and node:readline breaks a line there.
  const session = fixture(t, [message("user", "copied\u2028from a web page")]);
  assert.equal((await searchSessionContents([session], "web page")).results.length, 1);
});

test("a side chat read on past its boundary still leaves the inherited part out", async (t) => {
  const parent = fixture(t, [message("user", "alphainherit")], { id: "parent" });
  const side = sideSession(t, [{ ...message("user", "own first"), id: "own-1" }], { id: "side" });
  assert.equal((await searchSessionContents([parent, side], "own first")).results.length, 1);
  appendFileSync(side.path, `${JSON.stringify({ ...message("user", "own second"), id: "own-2" })}\n`);
  assert.equal((await searchSessionContents([parent, side], "second")).results[0].entryId, "own-2");
  assert.deepEqual((await searchSessionContents([parent, side], "alphainherit")).results.map((r) => r.session.id), ["parent"]);
});

test("searches while a session grows find what a first read of the file finds", async (t) => {
  const { searchSessionContents: search } = await jiti.import("./session-search.ts");
  const { searchSessionContents: fresh } = await createJiti(import.meta.url, { moduleCache: false }).import("./session-search.ts");
  assert.notEqual(search, fresh);
  let seed = 11;
  const next = (count) => (seed = (seed * 48271) % 2147483647) % count;
  const words = ["alpha", "beta", "gamma", "delta", "\u00e9cole", "\u4e2d\u6587"];
  const session = fixture(t, [message("user", "start")]);
  for (let round = 0; round < 150; round++) {
    const said = `${words[next(6)]} ${"pad ".repeat(next(300))}${next(40)}`;
    const line = Buffer.from(`${JSON.stringify({ ...message(next(3) ? "user" : "toolResult", said), id: `m${round}` })}\n`);
    // Half the searches see a line cut short, sometimes inside a character.
    const cut = next(2) ? line.length : next(line.length);
    appendFileSync(session.path, line.subarray(0, cut));
    const query = next(2) ? words[next(6)] : `${words[next(6)]} ${next(40)}`;
    await fresh([], "clear");
    assert.deepEqual(await search([session], query), await fresh([session], query), `round ${round}: ${query}`);
    appendFileSync(session.path, line.subarray(cut));
  }
});
test("serves the cached text while size and mtime stay put", async (t) => {
  // The cache is keyed by path + size + mtime, so a rewrite that keeps both is the one
  // change it cannot see. That is the trade the key buys; this pins it down. Without
  // an exported cache-size probe, this is also the only black-box proof that a later
  // query reads the cache instead of the file.
  const session = fixture(t, [message("user", "alpha one")]);
  // A whole millisecond: a rewrite can restore it exactly, sub-millisecond stamps cannot.
  const stamp = 1_600_000_000.5;
  utimesSync(session.path, stamp, stamp);
  await searchSessionContents([session], "absent");
  writeFileSync(session.path, JSON.stringify(message("user", "alpha two")) + "\n");
  utimesSync(session.path, stamp, stamp);
  assert.equal((await searchSessionContents([session], "alpha one")).results.length, 1);
  assert.equal((await searchSessionContents([session], "alpha two")).results.length, 0);
  // The size alone does not decide: the same bytes with a newer mtime are re-read.
  utimesSync(session.path, stamp + 1, stamp + 1);
  assert.equal((await searchSessionContents([session], "alpha two")).results.length, 1);
});

test("keeps a side chat's boundary when the cached text is reused", async (t) => {
  const parent = fixture(t, [message("user", "inherited parent words alphainherit")], { id: "parent" });
  const side = sideSession(t, [{ ...message("user", "something unrelated"), id: "own-msg" }], { id: "side", name: "Own Side Title" });
  await searchSessionContents([parent, side], "absent");
  const title = await searchSessionContents([parent, side], "own side title");
  assert.deepEqual(title.results.map(({ session: hit }) => hit.id), ["side"]);

  // A side file whose boundary never arrives reports no title either, cached or not.
  const boundaryless = fixture(t, [message("user", "own body betaown")], {
    id: "boundaryless",
    name: "Boundaryless Title",
    relation: { kind: "side", parentSessionId: "parent" },
  });
  await searchSessionContents([parent, boundaryless], "absent");
  assert.deepEqual((await searchSessionContents([parent, boundaryless], "boundaryless title")).results, []);
});

test("reports a capped file the same way from the cache", async (t) => {
  // The tail past MAX_FILE_BYTES is never searched; caching must not turn that into
  // a complete answer, and a hit inside the cap must still not report truncation.
  // One-megabyte lines keep the file large without thousands of JSON reads. They are
  // tool results, which are never searched: the cached text stays small.
  const session = fixture(t, []);
  const padding = "x".repeat(1_000_000);
  const lines = [JSON.stringify(message("user", "alphacap at the head"))];
  while (lines.length < 70) lines.push(JSON.stringify(message("toolResult", padding)));
  lines.push(JSON.stringify(message("user", "betacap past the cap")));
  writeFileSync(session.path, lines.join("\n") + "\n");

  assert.equal((await searchSessionContents([session], "absent")).truncated, true);
  assert.equal((await searchSessionContents([session], "absent")).truncated, true);
  const inside = await searchSessionContents([session], "alphacap");
  assert.equal(inside.results.length, 1);
  assert.equal(inside.truncated, false);
  const past = await searchSessionContents([session], "betacap");
  assert.deepEqual(past.results, []);
  assert.equal(past.truncated, true);
});

test("forgets a session the listing no longer shows", async (t) => {
  // pruneCache has no other black-box handle: the rewrite below keeps size and mtime,
  // so only a dropped entry lets the second query see the new text.
  const session = fixture(t, [message("user", "alpha one")]);
  const stamp = 1_600_000_000.5;
  utimesSync(session.path, stamp, stamp);
  await searchSessionContents([session], "absent");
  await searchSessionContents([], "absent");
  writeFileSync(session.path, JSON.stringify(message("user", "alpha two")) + "\n");
  utimesSync(session.path, stamp, stamp);
  assert.equal((await searchSessionContents([session], "alpha two")).results.length, 1);
});

test("rereads a side chat that an earlier listing showed without its relation", async (t) => {
  // A failed relation read lists a side chat as a plain session for one catalogue: its
  // text is then kept with the inherited history, which the side chat must not match.
  const parent = fixture(t, [{ ...message("user", "parent words"), id: "parent-msg" }], { id: "parent" });
  const side = sideSession(t, [{ ...message("user", "side own words"), id: "own-msg" }], { id: "side" });
  await searchSessionContents([parent, { ...side, relation: undefined }], "absent");
  assert.deepEqual((await searchSessionContents([parent, side], "alphainherit")).results, []);
});

test("a snippet's 80-character window never starts or ends in half an emoji", async (t) => {
  const emoji = "\u{1F600}";
  // Both window edges, 80 units from the match, fall inside a pair.
  const session = fixture(t, [message("user", `${emoji.repeat(100)} NEEDLE x${emoji.repeat(100)}`)]);
  const [hit] = (await searchSessionContents([session], "needle")).results;
  assert.equal(hit.match, "NEEDLE");
  for (const side of [hit.before, hit.after]) {
    assert.equal(side.isWellFormed(), true, side);
    assert.match(side, new RegExp(emoji, "u"));
  }
  assert.ok(hit.before.startsWith("..."));
  assert.ok(hit.after.endsWith("..."));
});

test("lines passed over by their first bytes are only those with nothing to search", async (t) => {
  const reply = (blocks) => ({ type: "message", id: "r", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "assistant", content: blocks } });
  const call = { type: "toolCall", id: "t", name: "write", arguments: { text: 'needlecall "type":"text" "message":{"role":"toolResult"' } };
  const session = fixture(t, [
    message("user", 'a user who pasted "message":{"role":"toolResult" needleuser'),
    { type: "message", id: "s", parentId: null, timestamp: "2026-01-01T00:00:00.000Z", message: { role: "user", content: "needlestring" } },
    message("toolResult", "needleresult"),
    reply([{ type: "thinking", thinking: "needlethought" }, call]),
    reply([{ type: "thinking", thinking: "hm" }, { type: "text", text: "needlereply" }, call]),
    // Another tool's order of keys, and a role that starts like a searched one.
    { message: { content: [{ text: "needleorder", type: "text" }], role: "assistant" }, type: "message", id: "o" },
    { type: "message", id: "p", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "needlelate" }] } },
    { type: "message", id: "q", message: { role: "userland", content: [{ type: "text", text: "needleland" }] } },
  ]);
  const found = async (word) => (await searchSessionContents([session], word)).results.length;
  for (const word of ["needleuser", "needlestring", "needlereply", "needleorder", "needlelate"]) assert.equal(await found(word), 1, word);
  for (const word of ["needleresult", "needlecall", "needlethought", "needleland"]) assert.equal(await found(word), 0, word);
});
