export const DEFAULT_CUSTOM_UI_COLUMNS = 92;
export const DEFAULT_CUSTOM_UI_ROWS = 40;
/** The fewest columns the page may narrow a custom UI to: a phone's panel in its smallest font. */
export const MIN_CUSTOM_UI_COLUMNS = 20;
/** The most columns a custom UI may ask for (`overlayOptions.width`). */
export const MAX_CUSTOM_UI_COLUMNS = 140;

export interface HeadlessCustomUiTerminal {
  readonly columns: number;
  readonly rows: number;
  readonly kittyProtocolActive: false;
  write(data: string): void;
}

export interface HeadlessCustomUiTui {
  readonly terminal: HeadlessCustomUiTerminal;
  requestRender(force?: boolean): void;
  getShowHardwareCursor(): boolean;
  setShowHardwareCursor(enabled: boolean): void;
  stop(): never;
  start(): never;
}

// pi's TUI `stop()` hands the real terminal to a child process (`spawnSync` with inherited
// stdio) and `start()` takes it back. The page draws the component from its lines; the
// server's own stdio is no terminal the person sees, so there is nothing to hand over. Say so,
// instead of "tui.stop is not a function", before the extension spawns anything.
export const NO_TERMINAL_HANDOVER =
  "Pi Web draws this extension's UI in the browser and has no terminal to hand over (tui.stop/tui.start)";

function noTerminalHandover(): never {
  throw new Error(NO_TERMINAL_HANDOVER);
}

// Fixed own properties: data enumerable, methods not, as on pi's classes.
const fixed = (value: unknown): PropertyDescriptor => ({
  value, enumerable: typeof value !== "function", writable: false, configurable: false,
});

/**
 * The `tui` a custom() or widget factory gets. Its size and methods are fixed, but neither object
 * is frozen, as pi's TUI and terminal are not: extensions keep their own state on them (gentle-pi
 * keys its sidebar on `tui.terminal`). Raw terminal writes (escape sequences, a bell) mean nothing
 * to the page and are dropped; the hardware cursor is remembered for the extension that saves and
 * restores it, while the page draws no cursor of its own. `columns` may be a function: a custom
 * UI's width follows the page's panel, as pi's terminal follows its window.
 */
export function createHeadlessCustomUiTui(
  requestRender: (force?: boolean) => void,
  columns: number | (() => number) = DEFAULT_CUSTOM_UI_COLUMNS,
  rows = DEFAULT_CUSTOM_UI_ROWS,
): HeadlessCustomUiTui {
  const terminal = Object.defineProperties({}, {
    columns: typeof columns === "function"
      ? { get: columns, enumerable: true, configurable: false }
      : fixed(columns),
    rows: fixed(rows),
    kittyProtocolActive: fixed(false),
    write: fixed(() => {}),
  }) as HeadlessCustomUiTerminal;

  let showHardwareCursor = false;
  return Object.defineProperties({}, {
    terminal: fixed(terminal),
    requestRender: fixed(requestRender),
    getShowHardwareCursor: fixed(() => showHardwareCursor),
    setShowHardwareCursor: fixed((enabled: boolean) => { showHardwareCursor = enabled === true; }),
    stop: fixed(noTerminalHandover),
    start: fixed(noTerminalHandover),
  }) as HeadlessCustomUiTui;
}
