import assert from "node:assert/strict";
import test from "node:test";
import { createTranscriptKeys, STEP_GROUP_SIZE, transcriptPieces, transcriptTurns } from "./transcript-segments.ts";

const call = { role: "assistant", content: [{ type: "toolCall", toolCallId: "t", toolName: "bash", input: {} }] };
const result = { role: "toolResult", toolCallId: "t", toolName: "bash", content: [] };
const answer = { role: "assistant", content: [{ type: "text", text: "done" }] };
const prompt = { role: "user", content: "go" };

const turnsOf = (keys, known, anchors, from = 0, boundary = -1) => (
  transcriptTurns(keys, from, (index) => anchors.includes(keys[index]), boundary, known)
    .map(({ key, start, end, anchored, loose }) => `${key}:${keys.slice(start, end).join("")}${anchored ? "" : loose ? " loose" : " part"}`)
);

test("splits at every anchor; what precedes the first is a part of a turn, or loose after a fold", () => {
  assert.deepEqual(turnsOf(["a", "b", "c", "d", "e"], createTranscriptKeys(), ["c"]), ["a:ab part", "c:cde"]);
  assert.deepEqual(turnsOf(["a", "b", "c"], createTranscriptKeys(), ["c"], 1), ["b:b loose", "c:c"]);
  assert.deepEqual(turnsOf(["a", "b", "c"], createTranscriptKeys(), ["c"], 0, 0), ["a:ab loose", "c:c"], "a side chat's own start");
  assert.deepEqual(turnsOf([], createTranscriptKeys(), []), []);
});

test("a turn keeps its key as pages land above it, and no two share one", () => {
  const known = createTranscriptKeys();
  assert.deepEqual(turnsOf(["d", "e", "f"], known, ["f"]), ["d:de part", "f:f"]);
  assert.deepEqual(turnsOf(["b", "c", "d", "e", "f"], known, ["f"]), ["d:bcde part", "f:f"]);
  assert.deepEqual(turnsOf(["a", "b", "c", "d", "e", "f"], known, ["b", "f"]), ["a:a part", "d:bcde", "f:f"]);
  // d starts a turn of its own after all.
  assert.deepEqual(turnsOf(["b", "c", "d", "e"], known, ["b", "d"]), ["d:bc", "d+:de"]);
});

const piecesOf = (list, known, start = 0) => (
  transcriptPieces(list.map(([, message]) => message), list.map(([key]) => key), start, list.length, known)
    .map(({ group, start: from, end }) => [group, end - from])
);
const steps = (from, to) => Array.from({ length: to - from }, (_, index) => [`s${from + index}`, (from + index) % 2 ? result : call]);

test("steps go in groups; a prompt, an answer and a note stay on their own", () => {
  const list = [["p", prompt], ...steps(0, 4), ["note", answer], ...steps(4, 6)];
  assert.deepEqual(piecesOf(list, createTranscriptKeys()), [[null, 1], ["s0", 4], [null, 1], ["s4", 2]]);
  assert.deepEqual(piecesOf(steps(0, STEP_GROUP_SIZE + 3), createTranscriptKeys()), [["s0", STEP_GROUP_SIZE], [`s${STEP_GROUP_SIZE}`, 3]]);
});

test("a step stays in its group: new ones fill the last, and a page above makes groups of its own", () => {
  const known = createTranscriptKeys();
  assert.deepEqual(piecesOf(steps(40, 80), known), [["s40", 32], ["s72", 8]]);
  assert.deepEqual(piecesOf(steps(40, 81), known), [["s40", 32], ["s72", 9]]);
  assert.deepEqual(piecesOf(steps(0, 81), known), [["s0", 32], ["s32", 8], ["s40", 32], ["s72", 9]]);
});
