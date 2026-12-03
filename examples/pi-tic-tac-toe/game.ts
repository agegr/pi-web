// The game itself: a board of nine cells, the person as X and the agent as O, X first.
// Nothing here draws or talks to pi.

export type Mark = "X" | "O";
export type Cell = Mark | "";

export interface Game {
  board: Cell[];
  turn: Mark;
  winner: Mark | "draw" | null;
}

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export function newGame(): Game {
  return { board: Array<Cell>(9).fill(""), turn: "X", winner: null };
}

function winnerOf(board: readonly Cell[]): Game["winner"] {
  for (const [a, b, c] of LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a] as Mark;
  }
  return board.every((cell) => cell) ? "draw" : null;
}

/** Plays `mark` at cell 0–8. Returns why it cannot, or null once played. */
export function play(game: Game, cell: number, mark: Mark): string | null {
  if (game.winner) return "The game is over.";
  if (game.turn !== mark) return `It is ${game.turn}'s turn.`;
  if (!Number.isInteger(cell) || cell < 0 || cell > 8) return "Cells are numbered 1 to 9.";
  if (game.board[cell]) return `Cell ${cell + 1} is taken.`;
  game.board[cell] = mark;
  game.winner = winnerOf(game.board);
  game.turn = mark === "X" ? "O" : "X";
  return null;
}

/** The board as the model reads it: free cells show their number. */
export function describe(game: Game): string {
  const row = (start: number) => game.board.slice(start, start + 3).map((cell, index) => ` ${cell || start + index + 1} `).join("|");
  return [row(0), "---+---+---", row(3), "---+---+---", row(6)].join("\n");
}

export function outcome(game: Game): string {
  if (game.winner === "draw") return "It is a draw.";
  if (game.winner === "X") return "X (the person) wins.";
  if (game.winner === "O") return "O (the agent) wins.";
  return game.turn === "X" ? "X (the person) to play." : "O (the agent) to play.";
}
