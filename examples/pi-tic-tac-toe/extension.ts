// pi-tic-tac-toe: a board a command opens and keeps open while the agent plays, written as
// Pi Web's ADR 0008 describes for a command's web card. The pi CLI loads this file as it is
// and shows the TUI board; Pi Web draws web/board.ts in a right-panel tab instead, and the
// pi-web/v1 message below is the only part of it that knows about Pi Web.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Board } from "./board";
import { describe, type Game, newGame, outcome, play } from "./game";

/** What the board's card sends back. */
type CardMessage = { type: "play"; cell: number } | { type: "new" };

export default function ticTacToe(pi: ExtensionAPI) {
  let game: Game = newGame();
  /** The open board's redraw, or null while no board is open. */
  let redraw: (() => void) | null = null;

  // The person's move hands the turn to the agent, as a message that starts a run.
  const personPlays = (cell: number) => {
    if (play(game, cell, "X")) return;
    redraw?.();
    pi.sendMessage(
      {
        customType: "tic-tac-toe",
        content: `${describe(game)}\n\n${outcome(game)}${game.winner ? "" : " You are O: play one cell with tic_tac_toe_play."}`,
        display: true,
      },
      { triggerTurn: !game.winner },
    );
  };
  const startOver = () => {
    game = newGame();
    redraw?.();
  };

  pi.registerCommand("tic-tac-toe", {
    description: "Play tic-tac-toe against the agent",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Tic-tac-toe needs an interactive session.", "warning");
        return;
      }
      if (redraw) {
        ctx.ui.notify("The board is already open.", "info");
        return;
      }
      await ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
        redraw = () => tui.requestRender();
        // Pi Web: draw this request with web/board.ts, in a right-panel tab, from the game's state.
        // Sent before the factory's first await.
        pi.events.emit("pi-web/v1/claim-ui", {
          entry: "./web/board.ts",
          placement: "panel",
          props: () => game,
          onMessage: (message: CardMessage) => {
            if (message.type === "play") personPlays(message.cell);
            else if (message.type === "new") startOver();
          },
        });
        return new Board(() => game, theme, personPlays, startOver, () => done(), () => tui.requestRender());
      });
      redraw = null;
    },
  });

  pi.registerTool({
    name: "tic_tac_toe_play",
    label: "Tic-tac-toe",
    description: "Play your move as O on the open tic-tac-toe board. Cells are numbered 1 to 9, left to right, top to bottom.",
    parameters: Type.Object({
      cell: Type.Integer({ minimum: 1, maximum: 9, description: "The free cell to play, 1 to 9" }),
    }),
    async execute(_toolCallId, params) {
      if (!redraw) throw new Error("No board is open: the person opens one with /tic-tac-toe.");
      const problem = play(game, params.cell - 1, "O");
      if (problem) throw new Error(problem);
      redraw();
      return { content: [{ type: "text", text: `${describe(game)}\n\n${outcome(game)}` }], details: { game } };
    },
  });
}
