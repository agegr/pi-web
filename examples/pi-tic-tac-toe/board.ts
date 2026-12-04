// The board as a pi TUI component: what the pi CLI shows, and what Pi Web shows in its tab
// when the web card cannot load.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Key, matchesKey } from "@earendil-works/pi-tui";
import { type Game, outcome } from "./game";

/** What the board draws: the game, the score since the board opened, and a stalled agent. */
export interface BoardState extends Game {
  score: { X: number; O: number; draw: number };
  stalled: boolean;
}

export class Board implements Component {
  private cursor = 4;

  constructor(
    private readonly state: () => BoardState,
    private readonly theme: Theme,
    private readonly onPlay: (cell: number) => void,
    private readonly onNewGame: () => void,
    private readonly onNudge: () => void,
    private readonly onClose: () => void,
    private readonly requestRender: () => void,
  ) {}

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape)) {
      this.onClose();
      return;
    }
    if (matchesKey(data, Key.up) && this.cursor > 2) this.cursor -= 3;
    else if (matchesKey(data, Key.down) && this.cursor < 6) this.cursor += 3;
    else if (matchesKey(data, Key.left) && this.cursor % 3 > 0) this.cursor -= 1;
    else if (matchesKey(data, Key.right) && this.cursor % 3 < 2) this.cursor += 1;
    else if (matchesKey(data, Key.enter) || matchesKey(data, Key.space)) {
      this.onPlay(this.cursor);
      return;
    } else if (data === "n") {
      this.onNewGame();
      return;
    } else if (data === "r") {
      this.onNudge();
      return;
    } else {
      return;
    }
    this.requestRender();
  }

  render(): string[] {
    const { theme } = this;
    const game = this.state();
    const cell = (index: number) => {
      const mark = game.board[index] || " ";
      const text = ` ${mark} `;
      if (index === this.cursor && !game.winner) return theme.bg("selectedBg", theme.fg("text", text));
      if (game.line?.includes(index)) return theme.bold(theme.fg("success", text));
      return theme.fg(mark === "X" ? "accent" : "text", text);
    };
    const row = (start: number) => `  ${cell(start)}│${cell(start + 1)}│${cell(start + 2)}`;
    const { score } = game;
    const status = game.stalled ? "The agent did not play. r asks it again." : outcome(game);
    return [
      // The first line names Pi Web's tab: the title alone.
      theme.bold("Tic-Tac-Toe"),
      theme.fg("muted", `you ${score.X} · agent ${score.O} · draws ${score.draw}`),
      "",
      row(0),
      "  ───┼───┼───",
      row(3),
      "  ───┼───┼───",
      row(6),
      "",
      theme.fg(game.winner ? "success" : game.stalled ? "warning" : "muted", status),
      theme.fg("dim", "arrows move · enter plays · n new game · esc closes"),
    ];
  }

  invalidate(): void {}
}
