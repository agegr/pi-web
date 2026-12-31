import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { extractHashQuery, filterSessionEntries } = await jiti.import("./session-fuzzy.ts");

test("extractHashQuery finds a # token at start or after whitespace", () => {
  assert.deepEqual(extractHashQuery(""), null);
  assert.deepEqual(extractHashQuery("abc"), null);
  // A # mid-word is not a token (same rule as @).
  assert.deepEqual(extractHashQuery("读一下#provider"), null);
  // Markdown heading: the second # is not preceded by whitespace, and a
  // heading with a space after # closes the token.
  assert.deepEqual(extractHashQuery("## heading"), null);
  // Token at line start, after whitespace, bare #, and a mid-word after space.
  assert.deepEqual(extractHashQuery("#provider"), { start: 0, query: "provider" });
  assert.deepEqual(extractHashQuery("帮我 #provider"), { start: 3, query: "provider" });
  assert.deepEqual(extractHashQuery("#"), { start: 0, query: "" });
  assert.deepEqual(extractHashQuery("a #"), { start: 2, query: "" });
  // A single # heading-like run without space reads as a token whose query
  // starts with #, mirroring how @@ behaves for files.
  assert.deepEqual(extractHashQuery("##heading"), { start: 0, query: "#heading" });
});

test("a # query may hold several words once it has begun", () => {
  // The picker's search narrows with every word, so the token cannot end at
  // the first space (#1716).
  assert.deepEqual(extractHashQuery("#agent harness"), { start: 0, query: "agent harness" });
  assert.deepEqual(extractHashQuery("帮我 #agent harness "), { start: 3, query: "agent harness " });
  // A space right after the hashes is still a Markdown heading.
  assert.deepEqual(extractHashQuery("# agent harness"), null);
  assert.deepEqual(extractHashQuery("## agent"), null);
  assert.deepEqual(extractHashQuery("### agent"), null);
  assert.deepEqual(extractHashQuery("notes\n#### Title"), null);
  // A token never spans a line break.
  assert.deepEqual(extractHashQuery("#agent\nharness"), null);
});

test("a later # on the line starts its own token", () => {
  // An issue number or a #tag earlier on the line is prose: the # being typed
  // now searches on its own, rather than as more words of the first one.
  assert.deepEqual(extractHashQuery("see issue #1801 and #"), { start: 20, query: "" });
  assert.deepEqual(extractHashQuery("see issue #1801 and #agent har"), { start: 20, query: "agent har" });
  assert.deepEqual(extractHashQuery("#agent harness #prov"), { start: 15, query: "prov" });
  // Only a # at the start or after whitespace starts a token.
  assert.deepEqual(extractHashQuery("#notes on C# code"), { start: 0, query: "notes on C# code" });
  // A heading line still opens no picker until a later token begins.
  assert.deepEqual(extractHashQuery("## heading"), null);
  assert.deepEqual(extractHashQuery("## heading #agent"), { start: 11, query: "agent" });
});

test("a # starts after CJK punctuation as after whitespace, and not after a bracket or a backtick", async () => {
  assert.deepEqual(extractHashQuery("看一下：#agent"), { start: 4, query: "agent" });
  assert.deepEqual(extractHashQuery("（#agent"), { start: 1, query: "agent" });
  assert.deepEqual(extractHashQuery("#agent harness，#prov"), { start: 15, query: "prov" });
  assert.deepEqual(extractHashQuery("line\n「#agent"), { start: 6, query: "agent" });
  // A letter, CJK or not, or a color as CSS, prose or inline code writes it is no token start.
  for (const text of ["C#", "读一下#provider", "color:#fff", 'fill="#fff', "a=#fff", "x(#agent", "(#fff", "a white (#", "`#3b82f6", "[#12ab"]) {
    assert.equal(extractHashQuery(text), null, text);
  }
  // pi's editor opens its menu for the same one-word tokens, and after a bracket or backtick.
  const { Editor } = await import("@earendil-works/pi-tui");
  const editor = new Editor({ requestRender() {} }, { borderColor: (text) => text, selectList: {} });
  for (const text of ["#a", "x #a", "看一下：#a", "（#a", "「#a", "C#a", "读#a", "a.#a", ":#a", '"#a', "=#a", "🙂#a", "🙂 #a"]) {
    editor.setText(text);
    assert.equal(extractHashQuery(text) !== null, editor.isInTriggerContext(), text);
  }
});

test("a number is an issue, not a session search", () => {
  // Enter takes the menu's first row, so an open one swallowed the send and
  // turned the number into a session that happened to mention it.
  for (const text of ["#1", "please fix issue #12", "fix #12 ", "fix #12 the layout", "is it #12?", "fix #12.", "修一下 #12的问题", "make it #333"]) {
    assert.equal(extractHashQuery(text), null, text);
  }
  // The number is prose to a later token as well.
  assert.deepEqual(extractHashQuery("see #1801 and #agent har"), { start: 14, query: "agent har" });
  // One that runs on into a word is a name.
  assert.deepEqual(extractHashQuery("#3d-viewer"), { start: 0, query: "3d-viewer" });
  assert.deepEqual(extractHashQuery("#2026-12 plan"), { start: 0, query: "2026-12 plan" });
  // A number after the first word still narrows the list.
  assert.deepEqual(extractHashQuery("#issue 12"), { start: 0, query: "issue 12" });
});

function session(id, { name = "", firstMessage = "", cwd = "/p/pi-web", projectRoot, modified = "2026-11-14T00:00:00Z" } = {}) {
  return { id, name, firstMessage, cwd, projectRoot: projectRoot ?? cwd, created: modified, modified };
}

test("filterSessionEntries narrows with every word of the query", () => {
  const sessions = [
    session("both", { name: "agent harness 收口", cwd: "/p/pi-web" }),
    session("only-agent", { name: "agent 会话整理", cwd: "/p/pi-web" }),
    session("only-harness", { firstMessage: "harness 检查项", cwd: "/p/pi-web" }),
  ];
  // Words may match different fields, in any order, and extra space is ignored.
  assert.deepEqual(filterSessionEntries(sessions, "harness agent").map((s) => s.id), ["both"]);
  assert.deepEqual(filterSessionEntries(sessions, "  agent   harness  ").map((s) => s.id), ["both"]);
  // One word on its own still widens to both of its sessions.
  assert.deepEqual(filterSessionEntries(sessions, "agent").map((s) => s.id).sort(), ["both", "only-agent"]);
});

test("filterSessionEntries ranks by name, first message, then cwd", () => {
  const sessions = [
    session("b", { name: "provider sync", firstMessage: "帮我看下 provider 插件", cwd: "/p/pi-web" }),
    session("a", { name: "web", firstMessage: "provider 配置问题", cwd: "/p/agent-autoloop" }),
    session("c", { name: "其它", firstMessage: "随便聊聊", cwd: "/p/pi-web" }),
  ];
  const byName = filterSessionEntries(sessions, "provider");
  assert.equal(byName.length, 2); // c matches nothing
  assert.equal(byName[0].id, "b"); // name exact
  assert.equal(byName[1].id, "a"); // first message
});

test("filterSessionEntries matches cwd basename and limits results", () => {
  const sessions = [
    session("d", { cwd: "/p/pi-web" }),
    session("e", { cwd: "/p/agent-autoloop" }),
  ];
  const byCwd = filterSessionEntries(sessions, "autoloop");
  assert.equal(byCwd.length, 1);
  assert.equal(byCwd[0].id, "e");
  assert.equal(filterSessionEntries(sessions, "nope").length, 0);
});

test("filterSessionEntries keeps catalogue order for an empty query, capped at the limit", () => {
  const sessions = [session("new", { modified: "2026-11-14T00:00:00Z" }), session("old", { modified: "2026-11-13T00:00:00Z" })];
  const all = filterSessionEntries(sessions, "", 5);
  assert.deepEqual(all.map((s) => s.id), ["new", "old"]);
  assert.equal(filterSessionEntries(sessions, "", 1).length, 1);
});

test("filterSessionEntries ranks the composer's project first", () => {
  const sessions = [
    session("other-new", { cwd: "/p/other", modified: "2026-11-14T01:00:00Z", projectRoot: "/p/other" }),
    session("mine-old", { cwd: "/p/pi-web/sub", modified: "2026-11-13T00:00:00Z", projectRoot: "/p/pi-web" }),
    session("mine-new", { cwd: "/p/pi-web", modified: "2026-11-14T02:00:00Z", projectRoot: "/p/pi-web" }),
  ];
  // Empty query: the current project's sessions (by recency), then the rest.
  assert.deepEqual(filterSessionEntries(sessions, "", 5, "/p/pi-web").map((s) => s.id), ["mine-new", "mine-old", "other-new"]);
  // With a query, project membership outranks the score ladder.
  const byQuery = filterSessionEntries([
    session("a", { name: "zzz provider", cwd: "/p/other", projectRoot: "/p/other" }),
    session("b", { name: "provider", cwd: "/p/pi-web", projectRoot: "/p/pi-web" }),
    session("c", { name: "provider 配置", cwd: "/p/other", projectRoot: "/p/other" }),
  ], "provider", 5, "/p/pi-web");
  assert.equal(byQuery[0].id, "b");
  // No current root: score order as before.
  const noRoot = filterSessionEntries([
    session("a", { name: "zzz provider", cwd: "/p/other", projectRoot: "/p/other" }),
    session("b", { name: "provider", cwd: "/p/pi-web", projectRoot: "/p/pi-web" }),
  ], "provider", 5);
  assert.equal(noRoot[0].id, "b");
});
