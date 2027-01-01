import assert from "node:assert/strict";
import test from "node:test";

const { changedWords } = await import("./changed-words.ts");

/** The marked text of each side, as pi's TUI would show it inverted. */
function marked(oldLine, newLine) {
  const words = changedWords(oldLine, newLine);
  if (!words) return null;
  return {
    removed: words.removed.map(([start, end]) => oldLine.slice(start, end)),
    added: words.added.map(([start, end]) => newLine.slice(start, end)),
  };
}

test("marks the one word that changed in a long line, not the line", () => {
  assert.deepEqual(
    marked('    const message = formatMessage(user, "Welcome back", options);', '    const message = formatMessage(user, "Welcome home", options);'),
    { removed: ["back"], added: ["home"] },
  );
  assert.deepEqual(marked("  if (count > 10) {", "  if (count >= 10) {"), { removed: [], added: ["="] });
});

test("leaves the shared indentation and the unchanged words around a change unmarked", () => {
  assert.deepEqual(marked("\t\treturn foo(a);", "\t\treturn foo(a, b);"), { removed: [], added: [", b"] });
  assert.deepEqual(marked("\tlet total = 0;", "\tlet total = 0; // reset"), { removed: [], added: ["// reset"] });
});

test("changed words only whitespace separates make one mark", () => {
  assert.deepEqual(marked("const a = first second third;", "const a = one two third;"), { removed: ["first second"], added: ["one two"] });
});

test("two changes apart in a line get a mark each", () => {
  assert.deepEqual(
    marked("export function load(path: string, limit = 10) {", "export function read(path: string, limit = 20) {"),
    { removed: ["load", "10"], added: ["read", "20"] },
  );
});

test("Chinese and Japanese text is compared per character, not as one word", () => {
  assert.deepEqual(marked("我喜欢吃苹果和香蕉。", "我喜欢吃葡萄和香蕉。"), { removed: ["苹果"], added: ["葡萄"] });
  assert.deepEqual(marked("title: 设置页面", "title: 设置窗口"), { removed: ["页面"], added: ["窗口"] });
});

test("marks nothing when the lines share nothing useful, are equal or differ only in whitespace", () => {
  assert.equal(marked("return foo(bar);", 'throw new Error("x");'), null);
  assert.equal(marked("alpha", "beta"), null);
  assert.equal(marked("same line", "same line"), null);
  assert.equal(marked("a  b", "a b"), null);
});

test("a very long line is not compared, and a long middle is marked whole", () => {
  const minified = "x=1;".repeat(3_000);
  assert.equal(changedWords(minified, minified + "y=2;"), null);

  // 300 tokens against 300: past the comparison table's cap, the middle between the common
  // start and end is one change instead of an exact word match.
  const middle = (word) => Array.from({ length: 150 }, (_, index) => `${word}${index}`).join(" ");
  const shared = Array.from({ length: 300 }, (_, index) => index).join(", ");
  const before = `call(${middle("a")}, ${shared})`;
  const after = before.replace(middle("a"), middle("b"));
  assert.deepEqual(marked(before, after), { removed: [middle("a")], added: [middle("b")] });
});
