import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

function handleSessionDeletedBody() {
  const start = source.indexOf("  const handleSessionDeleted = useCallback");
  const end = source.indexOf("  const handleOpenFile = useCallback", start);
  assert.notEqual(start, -1, "handleSessionDeleted callback not found");
  assert.notEqual(end, -1, "handleOpenFile callback not found after handleSessionDeleted");
  return source.slice(start, end);
}

// Runs the actual callback in a vm sandbox. `capturedSelectedSession` models
// the stale state the closure captured at the delete click; `active` is what
// the render-synced ref holds when the DELETE finally completes.
function runHandleSessionDeleted(capturedSelectedSession, active) {
  const state = {
    setSelectedSession: [],
    setNewSessionCwd: [],
    newSessionDraftId: null,
    sessionKey: 0,
    routerReplaced: null,
    refreshBumped: false,
    draftsMoved: [],
  };
  const context = vm.createContext({
    crypto: globalThis.crypto,
    window: { location: { pathname: "/", search: "" } },
    router: { replace: (url) => { state.routerReplaced = url; } },
    capturedSelectedSession,
    selectedSession: capturedSelectedSession, // the stale closure value, if the code reads it
    selectedSessionRef: { current: active },
    activeNewSessionDraftKeyRef: { current: null },
    newSessionDraftKeyFor: (draftId, cwd) => `new:${draftId}:${cwd}`,
    parkedNewSessionDraftKey: (cwd) => `parked-new:${cwd}`,
    rekeyDraft: (from, to) => { state.draftsMoved.push([from, to]); },
    invalidateWorkspaceRestore() {},
    clearTabOpenSession() {},
    setRefreshKey: () => { state.refreshBumped = true; },
    setNewSessionDraftId: (id) => { state.newSessionDraftId = id; },
    setSelectedSession: (value) => { state.setSelectedSession.push(value); },
    setNewSessionCwd: (value) => { state.setNewSessionCwd.push(value); },
    setSessionKey: (fn) => { state.sessionKey = fn(state.sessionKey); },
    setActiveTopPanel() {},
    useCallback: (callback) => callback,
  });
  vm.runInContext(stripTypeScriptTypes(`${handleSessionDeletedBody()}
    handleSessionDeleted("gone-session");
  `), context);
  return state;
}

// Runs handleSessionEnded with `shown` the main chat's session; handleSessionDeleted
// gives it a fresh composer whose draft key is `new:fresh:/project`.
function runHandleSessionEnded(sessionId, shown) {
  assert.match(source, /onSessionEnded=\{handleSessionEnded\}/);
  const start = source.indexOf("  const handleSessionEnded = useCallback");
  const end = source.indexOf("  // The Agents switcher's Delete", start);
  const state = { deleted: [], closed: [], moved: [] };
  const activeNewSessionDraftKeyRef = { current: null };
  const context = vm.createContext({
    useCallback: (callback) => callback,
    selectedSessionRef: { current: { id: shown } },
    activeNewSessionDraftKeyRef,
    chatInputRef: { current: { rekeyDraft: (from, to) => state.moved.push([from, to]) } },
    rekeyDraft: () => assert.fail("the composer's own rekey keeps its live text"),
    handleSessionDeleted: (id) => {
      state.deleted.push(id);
      if (id === shown) activeNewSessionDraftKeyRef.current = "new:fresh:/project";
    },
    handleCloseFileTab: (id) => state.closed.push(id),
  });
  vm.runInContext(stripTypeScriptTypes(`${source.slice(start, end)}
    handleSessionEnded(${JSON.stringify(sessionId)});
  `), context);
  return state;
}

test("an extension's session end leaves the session and closes only its panel", () => {
  const state = runHandleSessionEnded("side-session", "main-session");
  assert.deepEqual(state.deleted, ["side-session"]);
  assert.deepEqual(state.closed, ["agent:side-session"]);
  assert.deepEqual(state.moved, [], "the main chat's draft stays");
});

test("the main chat's session ending, or deleted elsewhere, hands its draft to the fresh composer", () => {
  const state = runHandleSessionEnded("main-session", "main-session");
  assert.deepEqual(state.deleted, ["main-session"]);
  assert.deepEqual(state.moved, [["main-session", "new:fresh:/project"]]);
});

test("a delete completing after the user navigated away keeps the new chat", () => {
  const deleting = { id: "gone-session", cwd: "/project-a", projectKey: "/project-a" };
  const navigatedTo = { id: "next-session", cwd: "/project-b", projectKey: "/project-b" };
  const state = runHandleSessionDeleted(deleting, navigatedTo);
  assert.equal(state.refreshBumped, true, "sidebar list still refreshes");
  assert.deepEqual(state.setSelectedSession, [], "selection is untouched");
  assert.deepEqual(state.setNewSessionCwd, [], "no empty composer");
  assert.equal(state.newSessionDraftId, null);
  assert.equal(state.sessionKey, 0, "chat does not remount");
  assert.equal(state.routerReplaced, null, "URL does not move");
});

test("a delete completing while the user is still on it falls back to the empty composer", () => {
  const session = { id: "gone-session", cwd: "/project-a", projectKey: "/project-a" };
  const state = runHandleSessionDeleted(session, session);
  assert.equal(state.refreshBumped, true);
  assert.deepEqual(state.setSelectedSession, [null]);
  assert.deepEqual(state.setNewSessionCwd, ["/project-a"]);
  assert.ok(state.newSessionDraftId);
  assert.equal(state.sessionKey, 1, "chat remounts as a fresh composer");
  assert.deepEqual(state.draftsMoved, [["parked-new:/project-a", `new:${state.newSessionDraftId}:/project-a`]], "with what was left unsent in the project");
  assert.equal(state.routerReplaced, `?cwd=${encodeURIComponent("/project-a")}`);
});

test("a side chat's stored draft goes only once its delete succeeded", async () => {
  const start = source.indexOf("  const handleDeleteFamilyMember = useCallback");
  const end = source.indexOf("\n  }, [", start);
  assert.notEqual(start, -1, "handleDeleteFamilyMember callback not found");
  for (const refusal of [null, { error: "HTTP 500" }]) {
    const cleared = [];
    const context = vm.createContext({
      useCallback: (callback) => callback,
      deleteFamilyMember: async () => refusal,
      clearDraft: (id) => cleared.push(id),
      handleCloseFileTab() {},
      selectedSessionRef: { current: null },
      handleSelectSession() {},
      setRefreshKey() {},
      handleSessionDeleted() {},
    });
    const handleDeleteFamilyMember = vm.runInContext(stripTypeScriptTypes(`${source.slice(start, end)}\n  }, []);\nhandleDeleteFamilyMember`), context);
    const error = await handleDeleteFamilyMember("side-chat", { id: "main" });
    assert.equal(error, refusal?.error ?? null);
    assert.deepEqual(cleared, refusal ? [] : ["side-chat"]);
  }
});
