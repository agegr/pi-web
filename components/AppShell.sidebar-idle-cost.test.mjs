import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

// lib/sidebar-open.ts is TypeScript; resolve it as the app does.
const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { SIDEBAR_SETTLE_MS, sidebarOpenAtBreakpoint } = await jiti.import("../lib/sidebar-open.ts");

const shell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const sidebar = await readFile(new URL("./SessionSidebar.tsx", import.meta.url), "utf8");
const tree = await readFile(new URL("./SessionTree.tsx", import.meta.url), "utf8");
const globals = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

function between(source, start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `start not found: ${start}`);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, `end not found after start: ${end}`);
  return source.slice(from, to);
}

// A closed sidebar is still mounted and still driven by the page's state. These
// are the three things it stops paying for while nobody can see it.

test("A: a settled closed sidebar stops rendering its contents, after the slide", () => {
  // The rule skips style, layout and paint for the panel's children; nothing is
  // unmounted, so rows, the explorer and the toolbar keep their state and scroll.
  assert.match(globals, /\.sidebar-container\.sidebar-settled > \*\s*\{\s*content-visibility: hidden;\s*\}/);
  // Set a moment after the close, never during it: the width transition is 200 ms
  // on a desktop and 250 ms on a phone, and a panel that stops drawing at once
  // would go blank instead of sliding away.
  assert.ok(SIDEBAR_SETTLE_MS > 250, `${SIDEBAR_SETTLE_MS} must outlast both transitions`);
  const settle = between(shell, "useEffect(() => {\n    if (sidebarOpen) return;\n    const timer = setTimeout(() => setSidebarSettled(true), SIDEBAR_SETTLE_MS);", "}, [sidebarOpen]);");
  assert.match(settle, /return \(\) => clearTimeout\(timer\);/);
  // Cleared before the reopening paint, or that frame shows an empty panel.
  assert.match(shell, /useLayoutEffect\(\(\) => \{\s*if \(sidebarOpen\) setSidebarSettled\(false\);\s*\}, \[sidebarOpen\]\);/);
  // The class is never on an open sidebar, whatever the state says.
  assert.match(shell, /\$\{sidebarSettled && !sidebarOpen \? " sidebar-settled" : ""\}/);
});

test("B: the tree's clock runs only while the tree is on screen", () => {
  const clock = between(tree, "useEffect(() => {\n    if (!visible) return;", "// Focus is tracked by row key");
  assert.match(clock, /setNow\(Date\.now\(\)\);/, "coming back ticks once, before the interval");
  assert.match(clock, /window\.setInterval\(\(\) => setNow\(Date\.now\(\)\), CLOCK_TICK_MS\)/);
  assert.match(clock, /\}, \[visible\]\);/, "the sidebar's state is the clock's dependency");
  // Both trees (the live one and the archive view) get it from one place.
  assert.match(sidebar, /const treeProps = \{\n    layout: treeLayout,\n    loading: treeLoading,\n    error,\n[^}]*visible,/);
});

test("C: the file tree does not refresh while the sidebar is closed or the page hidden, and reads once on the way back", () => {
  // The key still moves on every run: the file viewer's git refresh reads it too.
  const agentEnd = between(shell, "const handleAgentEnd = useCallback", "\n  // The badge is for an unseen tab");
  assert.match(agentEnd, /\n    setExplorerRefreshKey\(\(k\) => k \+ 1\);/);
  assert.match(shell, /gitRefreshKey=\{explorerRefreshKey\}/);
  // The sidebar holds a refresh back while closed or while the page is hidden
  // (a background tab still gets every tool end), and reads once on the way back.
  assert.match(sidebar, /const explorerOnScreen = visible && !pageHidden;/);
  assert.match(sidebar, /const pageHidden = usePageHidden\(\);/);
  const deferred = between(sidebar, "const explorerKeySeenRef = useRef<number | undefined>(undefined);", "}, [explorerRefreshKey, explorerOnScreen]);");
  assert.match(deferred, /if \(explorerRefreshKey === undefined \|\| !explorerOnScreen\) return;/);
  assert.match(deferred, /if \(explorerKeySeenRef\.current === explorerRefreshKey\) return;/);
});

test("a phone's closed drawer gets the same treatment", () => {
  // The class and the prop follow `sidebarOpen`, which on a phone is the drawer.
  assert.equal(sidebarOpenAtBreakpoint(true, true), false, "the phone's drawer is closed even for a desktop that is open");
  assert.match(shell, /visible=\{sidebarOpen\}/);
});
