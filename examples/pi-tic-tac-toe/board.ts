// The board as a pi TUI component: what the pi CLI shows, and what Pi Web shows in its tab
// when the web card cannot load.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Key, matchesKey } from "@earendil-works/pi-tui";
import { type Game, outcome } from "./game";

export class Board implements Component {
  private cursor = 4;

  constructor(
    private readonly game: () => Game,
    private readonly theme: Theme,
    private readonly onPlay: (cell: number) => void,
    private readonly onNewGame: () => void,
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
    } else {
      return;
    }
    this.requestRender();
  }

  render(): string[] {
    const { theme } = this;
    const game = this.game();
    const cell = (index: number) => {
      const mark = game.board[index] || " ";
      const text = ` ${mark} `;
      return index === this.cursor && !game.winner ? theme.bg("selectedBg", theme.fg("text", text)) : theme.fg(mark === "X" ? "accent" : "text", text);
    };
    const row = (start: number) => `  ${cell(start)}│${cell(start + 1)}│${cell(start + 2)}`;
    return [
      theme.bold("Tic-Tac-Toe"),
      "",
      row(0),
      "  ───┼───┼───",
      row(3),
      "  ───┼───┼───",
      row(6),
      "",
      theme.fg(game.winner ? "success" : "muted", outcome(game)),
      theme.fg("dim", "arrows move · enter plays · n new game · esc closes"),
    ];
  }

  invalidate(): void {}
}
