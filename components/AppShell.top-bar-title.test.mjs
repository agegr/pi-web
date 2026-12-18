import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const { sessionRowTitle } = await jiti.import("./SessionTree.tsx");

function body(name, endAnchor) {
  const start = source.indexOf(`const ${name} = `);
  assert.notEqual(start, -1, `${name} not found`);
  const end = source.indexOf(endAnchor, start);
  assert.notEqual(end, -1, `end anchor not found after ${name}`);
  return source.slice(start, end);
}

const title = body("renderTopBarSessionTitle", "// Icon only, right of the chat's actions");

test("the bar names the chat only where its row is off screen: a desktop with the sidebar hidden", () => {
  assert.match(title, /if \(isMobile \|\| sidebarOpen \|\| !selectedSession\) return null;/);
  // The row's own rule, so the bar and the sidebar never name a session differently.
  assert.match(title, /const title = sessionRowTitle\(selectedSession\);/);
  assert.match(source, /import \{ sessionRowTitle \} from "\.\/SessionTree";/);
});

test("the title takes the free space and cuts itself, never pushing the cells after it", () => {
  // The outer span owns the room and may shrink to nothing; the inner one carries the
  // padding and the cut, so a bar with no room for text costs the cells after it nothing.
  assert.match(title, /flex: 1, minWidth: 0/);
  assert.match(title, /alignSelf: "stretch", display: "flex", alignItems: "center", overflow: "hidden"/);
  assert.match(title, /minWidth: 0,\s*padding: "0 12px",/);
  assert.match(title, /overflow: "hidden",/);
  assert.match(title, /textOverflow: "ellipsis",/);
  assert.match(title, /whiteSpace: "nowrap",/);
  // The whole title stays readable where the cut hides it.
  assert.match(title, /title=\{title\}/);
  // It is text, not a control: nothing to click, nothing to focus.
  assert.doesNotMatch(title, /<button|onClick|role=|tabIndex/);
});

test("it sits right of the chat's actions, in the space the Debug button's auto margin took", () => {
  assert.match(
    source,
    /\{renderChatToolbarActions\(false\)\}\s*\{renderTopBarSessionTitle\(\)\}\s*\{renderDebugButton\(false\)\}/,
  );
  // Desktop only: the phone's bar keeps every pixel for its cells.
  const mobileBar = source.slice(source.indexOf("data-mobile-toolbar=\"true\""), source.indexOf("{!isMobile && ("));
  assert.doesNotMatch(mobileBar, /renderTopBarSessionTitle/);
  // The Debug button keeps its auto margin for when no title is there.
  const debug = body("renderDebugButton", "const renderMainFileToggle");
  assert.match(debug, /marginLeft: mobile \? 0 : "auto"/);
});

test("a long title is the row's own cut, and an emoji is never left in half", () => {
  const session = (over) => ({
    path: "/s.jsonl", id: "abcdefghijklmnop", cwd: "/w", created: "", modified: "",
    messageCount: 1, firstMessage: "", ...over,
  });
  assert.equal(sessionRowTitle(session({ name: "Named" })), "Named");
  assert.equal(sessionRowTitle(session({ firstMessage: "y".repeat(80) })), "y".repeat(50));
  // The cut is by code points, so the emoji at the boundary stays whole (50 points).
  const emojiTitle = sessionRowTitle(session({ firstMessage: `${"a".repeat(49)}\u{1F680} and the rest` }));
  assert.equal(emojiTitle, `${"a".repeat(49)}\u{1F680}`);
  assert.equal(emojiTitle.isWellFormed(), true);
});
