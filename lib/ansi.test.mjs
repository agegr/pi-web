import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./ansi.ts");
}

test("strips ANSI escape sequences", async () => {
  const { stripAnsi } = await loadSubject();

  assert.equal(stripAnsi("\x1b[31mred\x1b[0m plain"), "red plain");
  assert.equal(stripAnsi("answer\x1b_pi:c\x07"), "answer");
});

test("normalizes boxed custom panel lines while preserving ANSI codes", async () => {
  const { normalizeCustomPanelLines, stripAnsi } = await loadSubject();
  const lines = [
    "┌──────┐",
    "│ \x1b[32mOK\x1b[0m   │",
    "└──────┘",
  ];

  const normalized = normalizeCustomPanelLines(lines);

  assert.equal(normalized.length, 1);
  assert.equal(stripAnsi(normalized[0]), "OK");
  assert.match(normalized[0], /\x1b\[32m/);
});

test("a panel line loses its borders and unpainted trailing spaces, never its escapes", async () => {
  const { normalizeCustomPanelLines } = await loadSubject();
  const line = (text) => normalizeCustomPanelLines(["top", text, "end"])[1];

  // One space after the left border goes with it; the rest is the content's indent.
  assert.equal(line("\u2502   item   \u2502"), "  item");
  assert.equal(line("\u2503item\u2503"), "item");
  assert.equal(line("\x1b[2m\u2502\x1b[22m \x1b[31mred\x1b[39m  \x1b[2m\u2502\x1b[22m  "), "\x1b[2m\x1b[22m\x1b[31mred\x1b[39m\x1b[2m\x1b[22m");
  // The right border goes even when painted spaces follow it, and those stay.
  assert.equal(line("a \u2502\x1b[44m  \x1b[49m "), "a \x1b[44m  \x1b[49m");
  // Painted spaces before the border end the trimming.
  assert.equal(line("a\x1b[44m \x1b[49m  \u2502"), "a\x1b[44m \x1b[49m");
  assert.equal(line("\u2502"), "");
  assert.equal(line("\u2502 \u2502"), "");
  assert.equal(line("a \u2502 b"), "a \u2502 b");
});

test("draws pi-tui's fake cursor in reverse video in custom panel output", async () => {
  const { normalizeCustomPanelLines } = await loadSubject();

  assert.deepEqual(normalizeCustomPanelLines(["> value\x1b_pi:c\x07"]), ["> value"]);
  assert.deepEqual(
    normalizeCustomPanelLines(["> \x1b_pi:c\x07\x1b_pi:fc\x07中\x1b_pi:/fc\x07"]),
    ["> \x1b[7m中\x1b[27m"],
  );
  // The cursor after the last character is a reversed space: it shows, so it is not trimmed.
  assert.deepEqual(
    normalizeCustomPanelLines(["> \x1b_pi:c\x07\x1b_pi:fc\x07 \x1b_pi:/fc\x07   "]),
    ["> \x1b[7m \x1b[27m"],
  );
  assert.deepEqual(normalizeCustomPanelLines(["│ > ab\x1b[7m \x1b[27m     │"]), ["> ab\x1b[7m \x1b[27m"]);
});

test("keeps a custom panel's painted first and last rows, drops its blank ones", async () => {
  const { normalizeCustomPanelLines } = await loadSubject();
  const { Box, Text } = await import("@earendil-works/pi-tui");

  // pi-tui's Box draws its vertical padding as rows of spaces on its background.
  const box = new Box(1, 1, (text) => `\x1b[48;5;24m${text}\x1b[49m`);
  box.addChild(new Text("Deploy?", 0, 0));
  const lines = box.render(12);
  assert.equal(lines.length, 3);
  assert.deepEqual(normalizeCustomPanelLines(["", ...lines, "\x1b[2m   \x1b[22m"]), lines);

  // An empty input on the last row is only its cursor.
  assert.deepEqual(
    normalizeCustomPanelLines(["Name", "\x1b_pi:fc\x07 \x1b_pi:/fc\x07    ", ""]),
    ["Name", "\x1b[7m \x1b[27m"],
  );
});

test("resolves pi-tui cursor markers as pi's TUI does for a hidden terminal cursor", async () => {
  const { resolveTuiCursorMarkers } = await loadSubject();

  assert.equal(resolveTuiCursorMarkers("plain"), "plain");
  assert.equal(resolveTuiCursorMarkers("a\x1b_pi:c\x07\x1b_pi:fc\x07b\x1b_pi:/fc\x07c"), "a\x1b[7mb\x1b[27mc");
  // A line cut right after the cursor cell lost the end marker: the cursor ends with the line.
  assert.equal(resolveTuiCursorMarkers("a\x1b_pi:fc\x07b\nnext"), "a\x1b[7mb\x1b[27m\nnext");
});

test("splits reverse video into runs with their colours on the other plane", async () => {
  const { splitReverseVideo } = await loadSubject();

  assert.deepEqual(splitReverseVideo("plain"), [{ text: "plain", reverse: false }]);
  assert.deepEqual(splitReverseVideo("\x1b[31mred\x1b[0m"), [{ text: "\x1b[31mred\x1b[0m", reverse: false }]);
  assert.deepEqual(splitReverseVideo("ab\x1b[7mc\x1b[27md"), [
    { text: "ab", reverse: false },
    { text: "\x1b[39;49mc", reverse: true },
    { text: "\x1b[39;49md", reverse: false },
  ]);
  assert.deepEqual(splitReverseVideo("\x1b[31;44mA\x1b[7mB\x1b[0mC"), [
    { text: "\x1b[31;44mA", reverse: false },
    { text: "\x1b[34;41mB", reverse: true },
    { text: "\x1b[0;39;49mC", reverse: false },
  ]);
  // Extended and bright colours keep their arguments; other attributes pass through.
  assert.deepEqual(splitReverseVideo("\x1b[1;7;38;5;196;102mX\x1b[27m"), [
    { text: "\x1b[1;92;48;5;196mX", reverse: true },
    { text: "\x1b[38;5;196;102m", reverse: false },
  ]);
  // `:` sub-parameters: `4:0` ends the underline without a reset, `38:2::r:g:b` is one colour.
  assert.deepEqual(splitReverseVideo("\x1b[7mA\x1b[4:0mB\x1b[27m"), [
    { text: "\x1b[39;49mA\x1b[4:0;39;49mB", reverse: true },
    { text: "\x1b[39;49m", reverse: false },
  ]);
  assert.deepEqual(splitReverseVideo("\x1b[7mA\x1b[38:2::255:0:0mB"), [
    { text: "\x1b[39;49mA\x1b[39;48;2;255;0;0mB", reverse: true },
  ]);
  assert.deepEqual(splitReverseVideo("\x1b[7m\x1b[48:5:240mC"), [{ text: "\x1b[39;49m\x1b[38;5;240;49mC", reverse: true }]);
  // A colour set while reversed lands on the other plane.
  assert.deepEqual(splitReverseVideo("\x1b[7m\x1b[32mG"), [{ text: "\x1b[39;49m\x1b[39;42mG", reverse: true }]);
});

test("stripAnsi drops pi-tui fake cursor markers; a boxed panel keeps the cursor", async () => {
  const { stripAnsi, normalizeCustomPanelLines } = await loadSubject();

  assert.equal(stripAnsi("answer\x1b_pi:fc\x07中\x1b_pi:/fc\x07"), "answer中");
  assert.equal(stripAnsi("input\x1b_pi:c\x07\x1b_pi:fc\x07 \x1b_pi:/fc\x07"), "input ");

  const lines = [
    "┌────────────────────────────┐",
    "│ > \x1b_pi:c\x07\x1b_pi:fc\x07中\x1b_pi:/fc\x07                    │",
    "└────────────────────────────┘",
  ];
  assert.deepEqual(normalizeCustomPanelLines(lines), ["> \x1b[7m中\x1b[27m"]);
});

test("terminal cells: wide characters and symbols keep their columns, letters stay text", async () => {
  const { graphemeCells, terminalWidth, wrapTerminalCells } = await loadSubject();

  assert.equal(graphemeCells("中"), 2);
  assert.equal(graphemeCells("（"), 2);
  assert.equal(graphemeCells("√"), 1);
  assert.equal(graphemeCells("☑️"), 2);
  assert.equal(graphemeCells("\u200B"), 0);
  assert.equal(terminalWidth("│改造 ab\u200B│"), 9);
  assert.equal(terminalWidth("✅ 👨‍👩‍👧"), 5);

  assert.equal(wrapTerminalCells("plain &amp; ascii"), "plain &amp; ascii");
  assert.equal(
    wrapTerminalCells('<span class="ansi-green-fg">改 a</span>│√'),
    '<span class="ansi-green-fg"><span class="ansi-cell-2">改</span> a</span>│<span class="ansi-cell-1">√</span>',
  );
  // Attributes are never touched, even with non-ASCII in them.
  assert.equal(
    wrapTerminalCells('<a href="https://example.com/中">x</a>'),
    '<a href="https://example.com/中">x</a>',
  );
  // Letters stay text: a box per letter would reverse Arabic and break words apart.
  for (const word of ["مرحبا", "Größe", "Привет", "e\u0301", "a\u200Bb", "──→"]) {
    assert.equal(wrapTerminalCells(word), word);
  }
});
