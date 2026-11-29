import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const toolRunRow = source.slice(source.indexOf("function ToolRunRow("), source.indexOf("interface ProcessView"));
const mergeViews = source.slice(source.indexOf("function mergeToolRunViews("), source.indexOf("export function ChatWindow("));

test("a turn's steps merge their adjacent tool calls into one row", () => {
  // The fold holds the whole stretch: the views the process loop collects are
  // merged before the group renders them, so nineteen calls of one family read
  // as `bash ×19` with the nineteen one click away.
  assert.match(source, /const processViews: ProcessView\[\] = \[\];/);
  assert.match(source, /\{mergedProcessViews\}/);
  assert.match(source, /const mergedProcessViews = mergeToolRunViews\(processViews, t, revealProcess\);/);
  // Only notice lines, from steps that show nothing else: no fold for them.
  assert.match(source, /if \(processMessageCount === 0\) rendered\.push\(\.\.\.mergedProcessViews\);/);
});

test("a run being written merges as it will once it is history", () => {
  assert.match(source, /const liveViews: ProcessView\[\] = \[\];/);
  assert.match(source, /rendered\.push\(\.\.\.mergeToolRunViews\(liveViews, t, revealLive\)\);/);
  // A tool result shows under its own call, so it is no view of its own here:
  // skipping it is what lets the calls on either side of it read as one run.
  assert.match(source, /if \(liveMessage\.role === "toolResult"\) continue;/);
  assert.match(source, /\.\.\.\(liveAssistant \? responseToolFamily\(liveBlocks\) : NO_TOOL_RUN\),/);
});

test("a revealed stretch is left unmerged, so a search hit stays on screen", () => {
  assert.match(mergeViews, /if \(revealed\) return views\.map\(\(view\) => view\.node\);/);
  // The fold forces itself open for the same reason, and the live tail asks the
  // same question of the stretch it is about to merge.
  assert.match(source, /reveal=\{revealProcess\}/);
  assert.match(source, /revealLive \|\|= liveAssistant !== null/);
});

test("the row says what it holds, and keeps its identity while it grows", () => {
  assert.match(toolRunRow, /const label = `\$\{toolName\} ×\$\{count\}`;/);
  // A run's identity is its first member: the row is keyed by it, so a run that
  // grows while it streams keeps the reader's place instead of remounting.
  assert.match(mergeViews, /key=\{`tool-run-\$\{first\.messageIdx\}`\}/);
  // Collapsed by default, so a running turn does not grow without bound.
  assert.match(toolRunRow, /const \[open, setOpen\] = useState\(false\);/);
});
