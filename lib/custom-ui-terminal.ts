export const DEFAULT_CUSTOM_UI_COLUMNS = 92;
export const DEFAULT_CUSTOM_UI_ROWS = 40;

export interface HeadlessCustomUiTerminal {
  readonly columns: number;
  readonly rows: number;
  readonly kittyProtocolActive: false;
}

export interface HeadlessCustomUiTui {
  readonly terminal: HeadlessCustomUiTerminal;
  requestRender(force?: boolean): void;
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

export function createHeadlessCustomUiTui(
  requestRender: (force?: boolean) => void,
  columns = DEFAULT_CUSTOM_UI_COLUMNS,
  rows = DEFAULT_CUSTOM_UI_ROWS,
): HeadlessCustomUiTui {
  const terminal = Object.freeze({
    columns,
    rows,
    kittyProtocolActive: false as const,
  });

  return Object.freeze({ terminal, requestRender, stop: noTerminalHandover, start: noTerminalHandover });
}
