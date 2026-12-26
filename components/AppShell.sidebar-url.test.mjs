import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
// The reader the writer has to agree with on the parameter's name.
const navigation = await readFile(new URL("../lib/initial-navigation.ts", import.meta.url), "utf8");

function between(start, end) {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `start not found: ${start}`);
  const to = source.indexOf(end, from);
  assert.notEqual(to, -1, `end not found after start: ${end}`);
  return source.slice(from, to);
}

const sync = between(
  "// The address carries this tab's choice",
  "useEffect(() => {\n    if (!rightPanelOpen) return;",
);

test("the sidebar's open state goes into this tab's address", () => {
  assert.match(source, /sidebarSearchQuery[^;]*\} from "@\/lib\/sidebar-open";/);
  assert.match(sync, /const query = sidebarSearchQuery\(searchParams\.toString\(\), sidebarOpen\);/);
  assert.match(sync, /if \(query === null\) return;/);
  assert.match(sync, /router\.replace\(query \? `\$\{pathname\}\?\$\{query\}` : pathname, \{ scroll: false \}\);/);
  // A replace, never a push: hiding the sidebar is not a page to go back to.
  assert.doesNotMatch(sync, /router\.push|router\.back/);
});

test("the query is one of the effect's inputs, so a session pick cannot drop it", () => {
  // The app rebuilds the whole query when a session or a folder is picked, which
  // would otherwise take `sidebar=collapsed` with it and bring the sidebar back
  // on the next reload.
  assert.match(sync, /\}, \[isMobile, router, searchParams, sidebarOpen\]\);/);
});

test("a phone's drawer never writes the choice", () => {
  // Every pick and every backdrop tap closes the drawer; writing that into the
  // address would fill it with a parameter that means nothing there.
  assert.match(sync, /if \(isMobile\) return;/);
});

test("no store is involved: the decision is the address alone", () => {
  // The rejected shape: a shared localStorage key (another tab would inherit the
  // choice through a reload) plus a restore after the first paint.
  assert.doesNotMatch(source, /saveDesktopSidebarOpen|loadDesktopSidebarOpen|restoredSidebarOpen/);
  assert.doesNotMatch(source, /pi-web:sidebar-open/);
  assert.doesNotMatch(source, /sidebar-restoring/);
  assert.doesNotMatch(source, /sidebarUrlSpokeRef|sidebarMotionReady/);
});

test("a reload reads the address on the first render, so nothing flashes", () => {
  // The state is seeded from the URL and the width — no effect has to move it
  // afterwards. On a phone that matters most: what a mount effect sets has
  // React's idle priority, so a drawer closed by one stayed open, behind the
  // chat, for as long as the page was busy loading.
  assert.match(source, /const \[sidebarOpen, setSidebarOpen\] = useState\(\(\) => sidebarOpenAtBreakpoint\(isMobile, !initialNavigation\.sidebarCollapsed\)\);/);
  // Writer and reader name the same parameter the same way.
  assert.match(navigation, /sidebarCollapsed: searchParams\.get\("sidebar"\) === "collapsed",/);
});
