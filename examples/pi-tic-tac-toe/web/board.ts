// The board's web card for Pi Web (ADR 0008), drawn in a right-panel tab. It runs in a
// sandboxed frame with no network, as one self-contained module: no imports, so the board's
// shape (../board.ts, ../game.ts) is copied here. Erasable TypeScript only, and nothing newer
// than old Safari (16.2) parses. Colors are the app theme's variables, so it follows the theme.

type Mark = "X" | "O";
type Cell = Mark | "";
type State = {
  board: Cell[];
  turn: Mark;
  winner: Mark | "draw" | null;
  line: number[] | null;
  last: number | null;
  score: { X: number; O: number; draw: number };
  stalled: boolean;
};

type Card = {
  el: HTMLElement;
  /** The board, as the extension's props() returned it. */
  props: State | undefined;
  send(message: unknown): boolean;
  cancel(): boolean;
};

const SVG = "http://www.w3.org/2000/svg";

const CSS = `
.game { box-sizing: border-box; display: flex; flex-direction: column; align-items: center; gap: 16px; width: 100%; max-width: 360px; margin: 0 auto; padding: 20px 4px 12px; }
.head { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
.title { margin: 0; font-size: 15px; font-weight: 600; }
.score { display: flex; gap: 4px; font-size: 12px; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; background: var(--bg-subtle, var(--bg-hover)); }
.chip b { color: var(--text); font-weight: 600; }
.chip .x { color: var(--accent); }
.status { display: flex; align-items: center; gap: 8px; min-height: 28px; font-weight: 500; color: var(--text); transition: color 160ms ease; }
.status .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
.status.thinking { color: var(--text-muted); }
.status.win { color: var(--success, var(--accent)); }
.status.loss { color: var(--danger, var(--text)); }
.status.stalled { color: var(--warning, var(--text)); }
.dots { display: inline-flex; gap: 3px; }
.dots i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; animation: bounce 1.1s infinite ease-in-out; }
.dots i:nth-child(2) { animation-delay: 0.15s; }
.dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes bounce { 0%, 70%, 100% { opacity: 0.3; transform: translateY(0); } 35% { opacity: 1; transform: translateY(-3px); } }
.grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; width: min(100%, 300px); aspect-ratio: 1 / 1; }
.cell { position: relative; padding: 0; border-radius: 12px; border: 1px solid var(--border); background: var(--bg-panel); color: var(--text); cursor: pointer; transition: background 140ms ease, border-color 140ms ease, opacity 200ms ease, transform 120ms ease; }
.cell[aria-disabled="true"] { cursor: default; }
.cell.open:hover { background: var(--bg-hover); border-color: var(--accent); }
.cell.open:active { transform: scale(0.97); }
.cell:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.cell svg { position: absolute; inset: 18%; width: 64%; height: 64%; overflow: visible; }
.cell path, .cell circle { fill: none; stroke-width: 10; stroke-linecap: round; }
.cell .mx { stroke: var(--accent); }
.cell .mo { stroke: var(--text); }
.cell .ghost { opacity: 0; transition: opacity 120ms ease; }
.cell.open:hover .ghost, .cell.open:focus-visible .ghost { opacity: 0.25; }
.cell.new path, .cell.new circle { stroke-dasharray: 260; stroke-dashoffset: 260; animation: draw 320ms ease-out forwards; }
.cell.new path + path { animation-delay: 120ms; }
@keyframes draw { to { stroke-dashoffset: 0; } }
.cell.last { border-color: color-mix(in srgb, var(--text) 35%, var(--border)); }
.over .cell { opacity: 0.4; }
.over .cell.won { opacity: 1; border-color: var(--success, var(--accent)); background: color-mix(in srgb, var(--success, var(--accent)) 16%, var(--bg-panel)); animation: pop 360ms ease-out; }
.over.draw .cell { opacity: 0.7; }
@keyframes pop { 40% { transform: scale(1.06); } }
.bar { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; }
.button { font: inherit; font-size: 12px; padding: 5px 14px; border-radius: 8px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; transition: background 140ms ease; }
.button:hover { background: var(--bg-hover); }
.button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast, #fff); }
.button.primary:hover { background: var(--accent-hover, var(--accent)); }
.hint { margin: 0; font-size: 11px; color: var(--text-dim); text-align: center; }
@media (hover: none) { .hint { display: none; } }
@media (prefers-reduced-motion: reduce) { .game *, .game *::before { animation: none !important; transition: none !important; } .cell.new path, .cell.new circle { stroke-dashoffset: 0; } }
`;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function markSvg(mark: Mark, className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  if (mark === "X") {
    for (const d of ["M18 18 L82 82", "M82 18 L18 82"]) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      path.setAttribute("class", "mx");
      svg.appendChild(path);
    }
  } else {
    const circle = document.createElementNS(SVG, "circle");
    circle.setAttribute("cx", "50");
    circle.setAttribute("cy", "50");
    circle.setAttribute("r", "34");
    circle.setAttribute("class", "mo");
    svg.appendChild(circle);
  }
  return svg;
}

function chip(label: string, value: number, markClass?: string, mark?: string): HTMLElement {
  const element = node("span", "chip");
  if (mark) element.append(node("span", markClass, mark));
  element.append(label, node("b", undefined, String(value)));
  return element;
}

export default function boardCard(initial: Card) {
  let card = initial;
  const style = node("style");
  style.textContent = CSS;
  document.head.appendChild(style);

  const root = node("div", "game");
  const head = node("div", "head");
  const title = node("h1", "title", "Tic-Tac-Toe");
  const score = node("div", "score");
  score.setAttribute("aria-label", "Score");
  head.append(title, score);

  const status = node("div", "status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  const grid = node("div", "grid");
  grid.setAttribute("role", "grid");
  grid.setAttribute("aria-label", "Board");
  const cells: HTMLButtonElement[] = [];
  for (let index = 0; index < 9; index += 1) {
    const cell = node("button", "cell");
    cell.type = "button";
    cell.dataset.index = String(index);
    // Never disabled, so arrows can walk every cell; a taken one or the agent's turn does nothing.
    cell.addEventListener("click", () => {
      if (cell.getAttribute("aria-disabled") !== "true") card.send({ type: "play", cell: index });
    });
    cells.push(cell);
    grid.appendChild(cell);
  }

  const bar = node("div", "bar");
  const fresh = node("button", "button", "New game");
  fresh.type = "button";
  fresh.addEventListener("click", () => card.send({ type: "new" }));
  const close = node("button", "button", "Close");
  close.type = "button";
  close.addEventListener("click", () => card.cancel());
  bar.append(fresh, close);
  const hint = node("p", "hint", "You are ✕ and go first · 1–9 or arrows and Enter");

  root.append(head, status, grid, bar, hint);
  card.el.appendChild(root);

  // The marks on screen, so only a newly played one draws itself in.
  let shown: Cell[] | null = null;

  function drawStatus(state: State) {
    status.replaceChildren();
    let kind = "";
    if (state.winner === "X") {
      kind = "win";
      status.append("You win!");
    } else if (state.winner === "O") {
      kind = "loss";
      status.append("The agent wins");
    } else if (state.winner === "draw") {
      status.append("Draw");
    } else if (state.stalled) {
      kind = "stalled";
      const again = node("button", "button", "Ask again");
      again.type = "button";
      again.addEventListener("click", () => card.send({ type: "nudge" }));
      status.append("The agent didn’t play", again);
    } else if (state.turn === "O") {
      kind = "thinking";
      const dots = node("span", "dots");
      dots.append(node("i"), node("i"), node("i"));
      status.append(dots, "The agent is thinking");
    } else {
      status.append(node("span", "dot"), "Your move");
    }
    status.className = kind ? `status ${kind}` : "status";
  }

  function draw(state: State | undefined) {
    if (!state) return;
    const yourTurn = state.turn === "X" && !state.winner;
    state.board.forEach((mark, index) => {
      const cell = cells[index];
      const isNew = shown !== null && mark !== "" && shown[index] !== mark;
      const open = yourTurn && mark === "";
      if (shown === null || shown[index] !== mark || cell.childNodes.length === 0) {
        cell.replaceChildren(mark ? markSvg(mark, "") : markSvg("X", "ghost"));
      }
      const classes = ["cell"];
      if (open) classes.push("open");
      if (isNew) classes.push("new");
      if (state.line && state.line.includes(index)) classes.push("won");
      if (index === state.last && !state.winner) classes.push("last");
      cell.className = classes.join(" ");
      cell.setAttribute("aria-disabled", String(!open));
      cell.setAttribute("aria-label", mark ? `Cell ${index + 1}: ${mark === "X" ? "you" : "the agent"}` : `Cell ${index + 1}, empty`);
    });
    shown = state.board.slice();
    grid.className = state.winner ? (state.winner === "draw" ? "grid over draw" : "grid over") : "grid";
    score.replaceChildren(
      chip("You", state.score.X, "x", "✕"),
      chip("Draws", state.score.draw),
      chip("Agent", state.score.O, "", "○"),
    );
    drawStatus(state);
    fresh.className = state.winner ? "button primary" : "button";
  }

  function onKey(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
      event.preventDefault();
      cells[digit - 1].click();
      return;
    }
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -3, ArrowDown: 3 };
    const step = steps[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const at = cells.indexOf(document.activeElement as HTMLButtonElement);
    const from = at < 0 ? 4 : at;
    const next = from + step;
    const sameRow = Math.abs(step) === 3 || Math.floor(next / 3) === Math.floor(from / 3);
    if (next >= 0 && next < 9 && sameRow) cells[next].focus();
  }

  document.addEventListener("keydown", onKey);
  draw(card.props);

  return {
    update(next: Card) {
      card = next;
      draw(next.props);
    },
    dispose() {
      document.removeEventListener("keydown", onKey);
      style.remove();
    },
  };
}
