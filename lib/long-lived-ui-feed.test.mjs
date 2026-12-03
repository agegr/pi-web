import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { interopDefault: true, moduleCache: false });
const { createLongLivedUiFeed, longLivedUiLabel } = await jiti.import("./long-lived-ui-feed.ts");

const request = (id, lines, webCard = { placement: "panel" }) => ({ type: "extension_ui_request", id, method: "custom", lines, webCard });
const handlers = (calls = []) => ({
  input: (target, data) => calls.push(["input", target.id, data]),
  answer: (id, value) => calls.push(["answer", id, value]),
  message: (id, message) => calls.push(["message", id, message]),
  fallBack: (id) => calls.push(["fallBack", id]),
});

test("a tab is named by the first line with words, without the box drawing around it", () => {
  assert.equal(longLivedUiLabel(["", "\u001b[2m────────\u001b[0m", "──── \u001b[1mTic-Tac-Toe\u001b[0m ────", "Turn: X"]), "Tic-Tac-Toe");
  assert.equal(longLivedUiLabel(["────", "  "]), "");
});

test("the tabs keep their identity while only the lines change, so the shell does not redraw", () => {
  const feed = createLongLivedUiFeed(handlers());
  let notified = 0;
  feed.subscribe(() => { notified += 1; });
  feed.set([request("a", ["Game", "move 1"])]);
  const tabs = feed.getTabs();
  assert.deepEqual(tabs, [{ id: "extension:a", requestId: "a", label: "Game" }]);

  feed.set([request("a", ["Game", "move 2"])]);
  assert.equal(feed.getTabs(), tabs, "a render of the same UI keeps the tabs");
  assert.equal(feed.getRequests()[0].lines[1], "move 2", "the open tab reads the new lines");
  assert.equal(notified, 2);

  feed.set([request("a", ["Renamed"]), request("b", ["Other"])]);
  assert.notEqual(feed.getTabs(), tabs);
  assert.deepEqual(feed.getTabs().map((tab) => tab.label), ["Renamed", "Other"]);
  feed.set([]);
  assert.deepEqual(feed.getTabs(), []);
});

test("input goes to the open request it names, and to none once it closed", () => {
  const sent = [];
  const feed = createLongLivedUiFeed(handlers(sent));
  feed.set([request("a", ["Game"])]);
  feed.send("a", "\x1b");
  feed.send("gone", "x");
  feed.set([]);
  feed.send("a", "y");
  assert.deepEqual(sent, [["input", "a", "\x1b"]]);
});

test("a tab closes its card as cancel() would, and the TUI lines a failed card left with Esc", () => {
  const calls = [];
  const feed = createLongLivedUiFeed(handlers(calls));
  feed.set([request("card", ["Game"]), request("failed", ["Game"])]);
  feed.setCards({ sessionId: "s", fallbacks: new Set(["failed"]) });
  feed.close("card");
  feed.close("failed");
  feed.close("gone");
  assert.deepEqual(calls, [["answer", "card", undefined], ["input", "failed", "\x1b"]]);
});
