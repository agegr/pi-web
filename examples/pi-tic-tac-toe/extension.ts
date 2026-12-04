// pi-tic-tac-toe: a board a command opens and keeps open while the agent plays, written as
// Pi Web's ADR 0008 describes for a command's web card. The pi CLI loads this file as it is
// and shows the TUI board; Pi Web draws web/board.ts in a right-panel tab instead, and the
// pi-web/v1 message below is the only part of it that knows about Pi Web.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Board, type BoardState } from "./board";
import { hintOnce } from "./first-run";
import { describe, type Game, type Mark, newGame, outcome, play } from "./game";

/** What the board's card sends back. */
type CardMessage = { type: "play"; cell: number } | { type: "new" } | { type: "nudge" };

export default function ticTacToe(pi: ExtensionAPI) {
  let game: Game = newGame();
  /** Games won by each side, and drawn, since the board opened. */
  const score = { X: 0, O: 0, draw: 0 };
  /** The agent's run ended on its turn without a move: the board offers to ask again. */
  let stalled = false;
  /** The open board's redraw, or null while no board is open. */
  let redraw: (() => void) | null = null;
  /** What both boards draw. */
  const state = (): BoardState => ({ ...game, score: { ...score }, stalled });

  const move = (cell: number, mark: Mark): string | null => {
    const problem = play(game, cell, mark);
    if (!problem && game.winner) score[game.winner] += 1;
    return problem;
  };

  // Hands the turn to the agent, as a message that starts a run.
  const askAgent = () => {
    stalled = false;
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
  const personPlays = (cell: number) => {
    if (move(cell, "X")) return;
    askAgent();
  };
  const nudge = () => {
    if (stalled && game.turn === "O" && !game.winner) askAgent();
  };
  const startOver = () => {
    game = newGame();
    stalled = false;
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
          props: state,
          onMessage: (message: CardMessage) => {
            if (message.type === "play") personPlays(message.cell);
            else if (message.type === "new") startOver();
            else if (message.type === "nudge") nudge();
          },
        });
        return new Board(state, theme, personPlays, startOver, nudge, () => done(), () => tui.requestRender());
      });
      redraw = null;
    },
  });

  // A run that ends on the agent's turn without a move (stopped, or it answered in words).
  pi.on("agent_settled", () => {
    if (!redraw || game.winner || game.turn !== "O" || stalled) return;
    stalled = true;
    redraw();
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
      const problem = move(params.cell - 1, "O");
      if (problem) throw new Error(problem);
      redraw();
      return { content: [{ type: "text", text: `${describe(game)}\n\n${outcome(game)}` }], details: { game } };
    },
  });

  hintOnce(pi, "pi-tic-tac-toe", "pi-tic-tac-toe is installed: run /tic-tac-toe to play the agent.");
}
