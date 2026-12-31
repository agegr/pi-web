import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const { isHiddenRelation } = await createJiti(import.meta.url).import("../lib/session-family.ts");
const { sessionNotificationTitle } = await createJiti(import.meta.url).import("../lib/session-fork-name.ts");

function callbackBody(name, endAnchor) {
  const start = source.indexOf(`const ${name} = useCallback`);
  const end = source.indexOf(endAnchor, start);
  assert.notEqual(start, -1, `${name} callback not found`);
  assert.notEqual(end, -1, `end anchor not found after ${name}`);
  return source.slice(start, end);
}

function runHandleAgentEnd({ end, selectedSession, attention }) {
  const notifications = [];
  const context = vm.createContext({
    useCallback: (callback) => callback,
    setRefreshKey: () => {},
    setExplorerRefreshKey: () => {},
    selectedSession,
    isHiddenRelation,
    sessionNotificationTitle,
    shouldShowBrowserNotification: () => attention,
    deliverSessionNotification: (notice) => notifications.push(notice),
    translate: (key) => key,
    hiddenFinishedSessionIds: new Set(),
    setHiddenFinishedSessionIds: (updater) => {
      context.hiddenFinishedSessionIds = updater(context.hiddenFinishedSessionIds);
    },
  });
  vm.runInContext(
    stripTypeScriptTypes(`${callbackBody("handleAgentEnd", "\n  // The badge is for an unseen tab")}\nglobalThis.handleAgentEnd = handleAgentEnd;`),
    context,
  );
  context.handleAgentEnd(end);
  return { notifications, hiddenFinishedSessionIds: context.hiddenFinishedSessionIds };
}

test("a selected session that finishes while the tab is hidden badges the favicon (#1484)", () => {
  const selectedSession = { id: "open", name: "open" };
  const { notifications, hiddenFinishedSessionIds } = runHandleAgentEnd({
    end: { aborted: false },
    selectedSession,
    attention: true,
  });
  assert.equal(notifications.length, 1, "the browser Notification still fires");
  assert.deepEqual([...hiddenFinishedSessionIds], ["open"], "kept for the favicon until the tab opens");

  // The same finish while looking leaves no badge behind.
  const seen = runHandleAgentEnd({ end: { aborted: false }, selectedSession, attention: false });
  assert.equal(seen.notifications.length, 0);
  assert.deepEqual([...seen.hiddenFinishedSessionIds], []);
});

test("a stopped run, an unfinished task, a subagent or a side chat never badges (#1484)", () => {
  const selectedSession = { id: "open", name: "open" };
  for (const [label, end, session] of [
    ["aborted", { aborted: true }, selectedSession],
    ["subagents active", { aborted: false, subagentsActive: true }, selectedSession],
    ["subagent session", { aborted: false }, { ...selectedSession, relation: { kind: "subagent" } }],
    ["side chat", { aborted: false }, { ...selectedSession, relation: { kind: "side", parentSessionId: "parent" } }],
  ]) {
    const { hiddenFinishedSessionIds } = runHandleAgentEnd({ end, selectedSession: session, attention: true });
    assert.deepEqual([...hiddenFinishedSessionIds], [], label);
  }
});

test("the notification names the session as its row does and says how the reply begins or that the run failed", () => {
  const notice = (end, selectedSession) => {
    const [{ title, body }] = runHandleAgentEnd({ end, selectedSession, attention: true }).notifications;
    return { title, body };
  };
  const unnamed = { id: "open", firstMessage: "please look at\nthe login page" };
  assert.deepEqual(notice({ aborted: false, failed: true }, unnamed), { title: "please look at the login page", body: "i18n.taskFailed" });
  assert.deepEqual(notice({ aborted: false, reply: "The flash is gone." }, unnamed), { title: "please look at the login page", body: "The flash is gone." });
  assert.deepEqual(notice({ aborted: false }, { ...unnamed, name: "Login flash" }), { title: "Login flash", body: "i18n.taskFinished" });
  assert.deepEqual(notice({ aborted: false }, { id: "open", firstMessage: "(no messages)" }), { title: "i18n.sessionComplete", body: "i18n.taskFinished" });
  assert.deepEqual(notice({ aborted: false }, null), { title: "i18n.sessionComplete", body: "i18n.taskFinished" });
});

test("opening the tab drops the hidden finishes (#1484)", () => {
  assert.match(source, /document\.addEventListener\("visibilitychange", clearIfSeen\);/);
  assert.match(source, /window\.addEventListener\("focus", clearIfSeen\);/);
  assert.match(source, /setHiddenFinishedSessionIds\(\(prev\) => \(prev\.size === 0 \? prev : new Set\(\)\)\);/);
});
