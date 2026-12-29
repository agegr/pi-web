import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./custom-ui-terminal.ts");
}

test("headless custom UI exposes stable terminal dimensions", async () => {
  const { createHeadlessCustomUiTui, DEFAULT_CUSTOM_UI_COLUMNS, DEFAULT_CUSTOM_UI_ROWS } = await loadSubject();
  const tui = createHeadlessCustomUiTui(() => {});

  assert.deepEqual(tui.terminal, {
    columns: DEFAULT_CUSTOM_UI_COLUMNS,
    rows: DEFAULT_CUSTOM_UI_ROWS,
    kittyProtocolActive: false,
  });
  // The size and the methods stay as given.
  assert.throws(() => { tui.terminal.columns = 1; }, TypeError);
  assert.throws(() => { tui.requestRender = () => {}; }, TypeError);
});

test("headless custom UI's rows may follow the page's panel, as its columns do", async () => {
  const { createHeadlessCustomUiTui } = await loadSubject();
  let rows = 31;
  const tui = createHeadlessCustomUiTui(() => {}, 100, () => rows);
  assert.equal(tui.terminal.rows, 31);
  rows = 47;
  assert.equal(tui.terminal.rows, 47);
  // Still no setter: only the page's size changes it.
  assert.throws(() => { tui.terminal.rows = 1; }, TypeError);
});

test("headless custom UI leaves room for an extension's own state, as pi's TUI does", async () => {
  const { createHeadlessCustomUiTui } = await loadSubject();
  const tui = createHeadlessCustomUiTui(() => {});
  // gentle-pi's sidebar: `terminal[Symbol.for(...)] ??= state` threw on a frozen terminal.
  const key = Symbol.for("gentle-pi.experimental-sidebar.state");
  tui.terminal[key] ??= { active: false };
  assert.deepEqual(tui.terminal[key], { active: false });
  tui.cache = 1;
  assert.equal(tui.cache, 1);
});

test("headless custom UI drops raw terminal writes and remembers the hardware cursor", async () => {
  const { createHeadlessCustomUiTui } = await loadSubject();
  let renders = 0;
  const tui = createHeadlessCustomUiTui(() => { renders += 1; });
  // pi-permission-system's prompt notification: an escape sequence the page has no use for.
  assert.equal(tui.terminal.write("\u001b]9;Permission needed\u0007"), undefined);
  // pi-goal-x's dialogs save the cursor, hide it, and restore it on dispose.
  assert.equal(tui.getShowHardwareCursor(), false);
  tui.setShowHardwareCursor(true);
  assert.equal(tui.getShowHardwareCursor(), true);
  tui.setShowHardwareCursor(false);
  assert.equal(tui.getShowHardwareCursor(), false);
  assert.equal(renders, 0);
});

test("headless custom UI supports plugin rendering and render requests", async () => {
  const { createHeadlessCustomUiTui } = await loadSubject();
  let renders = 0;
  const tui = createHeadlessCustomUiTui(() => { renders += 1; }, 80, 24);
  const pluginComponent = {
    render: (width) => [`${width}:${tui.terminal.columns}x${tui.terminal.rows}`],
  };

  assert.deepEqual(pluginComponent.render(80), ["80:80x24"]);
  tui.requestRender();
  assert.equal(renders, 1);
});

test("headless custom UI refuses to hand the terminal over, by name", async () => {
  const { createHeadlessCustomUiTui, NO_TERMINAL_HANDOVER } = await loadSubject();
  const tui = createHeadlessCustomUiTui(() => {});
  assert.throws(() => tui.stop(), { message: NO_TERMINAL_HANDOVER });
  assert.throws(() => tui.start(), { message: NO_TERMINAL_HANDOVER });
});
