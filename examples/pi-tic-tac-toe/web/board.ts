// The board's web card for Pi Web (ADR 0008), drawn in a right-panel tab. It runs in a
// sandboxed frame with no network, as one self-contained module: no imports, so the game's
// shape is copied here. Erasable TypeScript only, and nothing newer than old Safari (16.2) parses.

type Cell = "X" | "O" | "";
type Game = { board: Cell[]; turn: "X" | "O"; winner: "X" | "O" | "draw" | null };

type Card = {
  el: HTMLElement;
  /** The game, as the extension's props() returned it. */
  props: Game | undefined;
  send(message: unknown): boolean;
  cancel(): boolean;
};

const CSS = `
.game { display: flex; flex-direction: column; align-items: center; gap: 14px; padding: 24px 12px; }
.title { margin: 0; font-size: 15px; font-weight: 600; }
.grid { display: grid; grid-template-columns: repeat(3, 72px); grid-template-rows: repeat(3, 72px); gap: 6px; }
.cell { font: inherit; font-size: 30px; font-weight: 600; border-radius: 8px; border: 1px solid var(--border); background: var(--bg-panel); color: var(--text); cursor: pointer; }
.cell:hover:not(:disabled) { background: var(--bg-hover); }
.cell:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.cell:disabled { cursor: default; }
.cell.x { color: var(--accent); }
.status { color: var(--text-muted); min-height: 1.5em; }
.status.over { color: var(--text); font-weight: 600; }
.bar { display: flex; gap: 8px; }
.button { font: inherit; font-size: 12px; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; }
`;

function status(game: Game): string {
  if (game.winner === "draw") return "Draw";
  if (game.winner === "X") return "You win";
  if (game.winner === "O") return "The agent wins";
  return game.turn === "X" ? "Your move" : "The agent is playing…";
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "button";
  element.textContent = label;
  element.addEventListener("click", onClick);
  return element;
}

export default function boardCard(card: Card) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = document.createElement("div");
  root.className = "game";
  const title = document.createElement("h1");
  title.className = "title";
  title.textContent = "Tic-Tac-Toe";
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.setAttribute("role", "grid");
  const cells: HTMLButtonElement[] = [];
  for (let index = 0; index < 9; index += 1) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cell";
    cell.addEventListener("click", () => card.send({ type: "play", cell: index }));
    cells.push(cell);
    grid.appendChild(cell);
  }
  const line = document.createElement("div");
  line.className = "status";
  line.setAttribute("aria-live", "polite");
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.appendChild(button("New game", () => card.send({ type: "new" })));
  bar.appendChild(button("Close", () => card.cancel()));
  root.append(title, grid, line, bar);
  card.el.appendChild(root);

  const draw = (game: Game | undefined) => {
    if (!game) return;
    const yourTurn = game.turn === "X" && !game.winner;
    game.board.forEach((mark, index) => {
      const cell = cells[index];
      cell.textContent = mark;
      cell.className = mark === "X" ? "cell x" : "cell";
      cell.disabled = !yourTurn || mark !== "";
      cell.setAttribute("aria-label", mark ? `Cell ${index + 1}: ${mark}` : `Cell ${index + 1}`);
    });
    line.textContent = status(game);
    line.className = game.winner ? "status over" : "status";
  };
  draw(card.props);

  return {
    update(next: Card) {
      draw(next.props);
    },
  };
}
