import assert from "node:assert/strict";
import test from "node:test";

const { sidebarOpenAtBreakpoint, sidebarSearchQuery, toggleSidebarOpen } = await import("../lib/sidebar-open.ts");

// AppShell's sidebar state: open unless the URL collapsed it, with the desktop
// preference beside it. `resize` is its [isMobile] effect, `runToggle` the
// sidebar button (handleSidebarToggle).
function setup(collapsed = false) {
  assert.equal(toggleSidebarOpen({ open: false, desktopOpen: true }, true).desktopOpen, true, "desktop preference must be independent of drawer state");
  const context = { isMobile: false, sidebarOpen: !collapsed, desktopOpen: !collapsed };
  const runToggle = () => {
    const next = toggleSidebarOpen({ open: context.sidebarOpen, desktopOpen: context.desktopOpen }, context.isMobile);
    context.sidebarOpen = next.open;
    context.desktopOpen = next.desktopOpen;
  };
  const resize = (mobile) => {
    context.isMobile = mobile;
    context.sidebarOpen = sidebarOpenAtBreakpoint(mobile, context.desktopOpen);
  };
  return { context, runToggle, resize };
}

test("closing a mobile drawer restores the previously open desktop sidebar", () => {
  const state = setup();
  state.resize(true); assert.equal(state.context.sidebarOpen, false);
  state.runToggle(); assert.equal(state.context.sidebarOpen, true);
  state.runToggle(); assert.equal(state.context.sidebarOpen, false);
  state.resize(false); assert.equal(state.context.sidebarOpen, true);
});

test("opening a mobile drawer does not reopen an explicitly collapsed desktop sidebar", () => {
  const state = setup(); state.runToggle();
  assert.equal(state.context.sidebarOpen, false);
  state.resize(true); state.runToggle();
  state.resize(false); assert.equal(state.context.sidebarOpen, false);
  state.runToggle(); state.resize(true); state.resize(false);
  assert.equal(state.context.sidebarOpen, true);
});

test("URL sidebar collapse survives hydration and repeated breakpoint crossings", () => {
  const state = setup(true);
  state.resize(false); assert.equal(state.context.sidebarOpen, false);
  state.resize(true); state.runToggle(); state.resize(false);
  assert.equal(state.context.sidebarOpen, false);
  state.resize(true); state.resize(false); assert.equal(state.context.sidebarOpen, false);
});

// The address is this tab's memory of the choice (no store, nothing to restore
// after paint): a reload reads it in getInitialNavigation(), and another tab
// has its own address.
test("the query says whether this tab's sidebar is closed, and nothing else", () => {
  // Open: the parameter is not there, which a fresh tab and a reload both read as open.
  assert.equal(sidebarSearchQuery("", true), null, "already open: nothing to replace");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", true), "", "the parameter goes");
  assert.equal(sidebarSearchQuery("sidebar=open", true), null, "any value but collapsed reads as open");
  // Closed.
  assert.equal(sidebarSearchQuery("", false), "sidebar=collapsed");
  assert.equal(sidebarSearchQuery("sidebar=open", false), "sidebar=collapsed", "an open link toggled closed");
  assert.equal(sidebarSearchQuery("sidebar=collapsed", false), null, "already closed: nothing to replace");
  // The rest of the address is kept: a session, a folder, both.
  assert.equal(sidebarSearchQuery("session=abc", false), "session=abc&sidebar=collapsed");
  assert.equal(sidebarSearchQuery("session=abc&sidebar=collapsed", true), "session=abc");
  assert.equal(sidebarSearchQuery("cwd=%2Ftmp%2Fx", false), "cwd=%2Ftmp%2Fx&sidebar=collapsed");
  // A round trip: what a reload would read back. The second call returning null is
  // also what makes AppShell’s effect settle: it replaces once, then finds the
  // query consistent and stops.
  const closed = sidebarSearchQuery("session=abc", false);
  assert.equal(new URLSearchParams(closed).get("sidebar"), "collapsed");
  assert.equal(new URLSearchParams(sidebarSearchQuery(closed, true)).get("sidebar"), null);
});
