import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { getMarkdownListEdit } = await createJiti(import.meta.url).import("./markdown-list-continuation.ts");

// One | marks the caret, two enclose a selection. Null leaves the edit to the browser.
function editList(input, inputType) {
  const start = input.indexOf("|");
  const end = Math.max(start, input.lastIndexOf("|") - 1);
  const value = input.replaceAll("|", "");
  const edit = getMarkdownListEdit(value, start, end, inputType);
  if (!edit) return null;
  const next = value.slice(0, edit.start) + edit.text + value.slice(edit.end);
  return next.slice(0, edit.caret) + "|" + next.slice(edit.caret);
}

const breakLine = (input) => editList(input, "insertLineBreak");

test("continues ordered lists with the next number and the same delimiter", () => {
  assert.equal(breakLine("1. first|"), "1. first\n2. |");
  assert.equal(breakLine("1) first|"), "1) first\n2) |");
  assert.equal(breakLine("9. ninth|"), "9. ninth\n10. |");
  assert.equal(breakLine("09. ninth|"), "09. ninth\n10. |");
  assert.equal(breakLine("1.  wide gap|"), "1.  wide gap\n2.  |");
});

test("continues Chinese enumerations with or without a following space", () => {
  assert.equal(breakLine("1、第一项|"), "1、第一项\n2、|");
  assert.equal(breakLine("1、 第一项|"), "1、 第一项\n2、 |");
  assert.equal(breakLine("2020、2021年都有更新|"), null);
});

test("continues bullet and task lists", () => {
  assert.equal(breakLine("- apple|"), "- apple\n- |");
  assert.equal(breakLine("* apple|"), "* apple\n* |");
  assert.equal(breakLine("+ apple|"), "+ apple\n+ |");
  assert.equal(breakLine("- [x] done|"), "- [x] done\n- [ ] |");
  assert.equal(breakLine("- [ ] todo|"), "- [ ] todo\n- [ ] |");
  assert.equal(breakLine("1. [X] done|"), "1. [X] done\n2. [ ] |");
});

test("renumbers consecutive siblings, keeping nested lists and their indentation", () => {
  assert.equal(breakLine("1. parent\n   - child|"), "1. parent\n   - child\n   - |");
  assert.equal(breakLine("- a\n\t2. tabbed|"), "- a\n\t2. tabbed\n\t3. |");
  assert.equal(breakLine("1. one|\n2. two"), "1. one\n2. |\n3. two");
  assert.equal(breakLine("1. a|b\n2. c\n   1. child\n3. d"), "1. a\n2. |b\n3. c\n   1. child\n4. d");
  assert.equal(breakLine("1. a\n   1. b|\n   2. c\n2. d"), "1. a\n   1. b\n   2. |\n   3. c\n2. d");
});

test("keeps the original markers and stops at jumps, different lists and prose", () => {
  assert.equal(breakLine("08) a|\n09)  [X] b\n10) c"), "08) a\n09) |\n10)  [X] b\n11) c");
  assert.equal(breakLine("1、甲|\n2、乙\n7、丙"), "1、甲\n2、|\n3、乙\n7、丙");
  for (const tail of ["2) b", "1. b", "\n2. b", "text\n2. b", "```\n2. b\n```"]) {
    assert.equal(breakLine(`1. a|\n${tail}`), `1. a\n2. |\n${tail}`);
  }
});

test("removing a whole item closes the gap, leaving partial deletions native", () => {
  const remove = (input) => editList(input, "deleteContentBackward");
  assert.equal(remove("1. a\n2. |\n3. b"), "1. a|\n2. b");
  assert.equal(remove("1. a|\n2. b|\n3. c\n7. d"), "1. a|\n2. c\n7. d");
  assert.equal(remove("1. a\n|2. b\n3. c\n|4. d"), "1. a\n|2. d");
  assert.equal(editList("|9. a\n|10. b", "deleteContentForward"), "|9. b");
  assert.equal(editList("|09. a\n|10. b", "deleteByCut"), "|09. b");
  assert.equal(remove("1. |a|\n2. b"), null);
  assert.equal(remove("1. a|\n2. b"), null);
  assert.equal(remove("|1. a\n|7. b"), null);
  assert.equal(remove("```\n|1. a\n|2. b\n```"), null);
});

test("moves text after the caret into the new item", () => {
  assert.equal(breakLine("1. first|second"), "1. first\n2. |second");
});

test("an empty item ends the list instead of adding another marker", () => {
  assert.equal(breakLine("1. first\n2. |"), "1. first\n|");
  assert.equal(breakLine("- a\n- |"), "- a\n|");
  assert.equal(breakLine("- a\n- [ ] |"), "- a\n|");
  assert.equal(breakLine("- a\n- [ ]|"), "- a\n|");
  assert.equal(breakLine("- a\n  -   |\nnext"), "- a\n|\nnext");
  assert.equal(breakLine("1、第一项\n2、|"), "1、第一项\n|");
});

test("leaves ordinary lines and non-list syntax to the native newline", () => {
  for (const input of [
    "plain text|",
    "-no space|",
    "**bold**|",
    "1.5 meters|",
    "2024.|",
    "---|",
    "* * *|",
    "- - -|",
    "#1. heading|",
    "",
  ]) {
    assert.equal(breakLine(input.includes("|") ? input : "|"), null, input);
  }
});

test("does not continue when the caret is inside the marker or before it", () => {
  assert.equal(breakLine("|1. first"), null);
  assert.equal(breakLine("1.| first"), null);
  assert.equal(breakLine("  |- nested"), null);
});

test("does not continue list-looking lines inside fenced code", () => {
  assert.equal(breakLine("```\n- not a list|"), null);
  assert.equal(breakLine("~~~md\n1. not a list|"), null);
  assert.equal(breakLine("````\n```\n- still code|"), null);
  assert.equal(breakLine("```\ncode\n```\n- list|"), "```\ncode\n```\n- list\n- |");
});

test("leaves selections to the native newline", () => {
  assert.equal(breakLine("1. |first|"), null);
});
