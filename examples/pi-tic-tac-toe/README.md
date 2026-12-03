# pi-tic-tac-toe

Tic-tac-toe against the agent for [pi](https://pi.dev). `/tic-tac-toe` opens a
board and keeps it open: you play X, and each move hands the turn to the agent,
which plays O with the `tic_tac_toe_play` tool.

It is also Pi Web's example of a command's web card ([ADR
0008](../../docs/adr/0008-web-plugins.md)). The pi CLI shows the board as a TUI
component. Pi Web draws it as a card in a right-panel tab, beside an idle chat
where the agent's moves show up, and falls back to the TUI board if the card
cannot load. [`pi-ask-user`](../pi-ask-user) is the example of a tool's card.

## Install

From a checkout of this repository:

```bash
pi install ./examples/pi-tic-tac-toe
```

## Files

| File | Runs in | What it does |
|---|---|---|
| `extension.ts` | pi | Registers `/tic-tac-toe` and `tic_tac_toe_play`, opens the board with `ctx.ui.custom`, and sends Pi Web's claim |
| `board.ts` | pi | The TUI board: the CLI's UI, and Pi Web's fallback |
| `game.ts` | pi | The rules, and the board as the model reads it |
| `web/board.ts` | Pi Web's card frame | The card. One self-contained module with no imports |

## The claim

The command's `custom()` factory names the card, where it goes, and how it is
fed:

```ts
pi.events.emit("pi-web/v1/claim-ui", {
  entry: "./web/board.ts",   // inside this extension's folder
  placement: "panel",        // a right-panel tab; "float" takes the panel's place
  props: () => game,         // JSON the card draws, read on each tui.requestRender()
  onMessage: (message) => …, // what the card's send(message) delivers
});
```

The game lives in the extension, as it does for the TUI. A move from either
side changes it and calls `tui.requestRender()`, which redraws the TUI board
and sends the card its new props. Closing the tab is the card's `cancel()`:
the command's `custom()` resolves and the board is gone.

The game is not saved: a reload or a new session starts a new one.
