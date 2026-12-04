import assert from "node:assert/strict";
import test from "node:test";

const { sidebarOpenAtBreakpoint, toggleSidebarOpen } = await import("../lib/sidebar-open.ts");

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
