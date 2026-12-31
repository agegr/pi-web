import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST: previewRoute } = await jiti.import("./relocate/preview/route.ts");
const { POST: executeRoute } = await jiti.import("./relocate/route.ts");
const { GET: getSessionList } = await jiti.import("./route.ts");
const {
  invalidateSessionListCache,
  invalidateSessionPathCache,
  listAllSessions,
} = await jiti.import("../../../lib/session-reader.ts");
const { invalidateProjectCache } = await jiti.import("../../../lib/worktree.ts");
const { resetSessionUiStateCacheForTests, updateSessionUiState, readSessionUiState } = await jiti.import("../../../lib/session-ui-state.ts");
const { createSideSession } = await jiti.import("../../../lib/session-fork.ts");
const { RELOCATE_NOTE_TYPE } = await jiti.import("../../../lib/session-relocate.ts");
const { projectIdentityKey } = await jiti.import("../../../lib/project-identity.ts");
const { SessionManager } = await jiti.import("@earendil-works/pi-coding-agent");

const JSON_HEADERS = { host: "localhost", "Content-Type": "application/json" };

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), "pi-web-relocate-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const previousHome = process.env.HOME;
  const previousUserProfile = process.env.USERPROFILE;
  const previousRegistry = globalThis.__piSessions;
  process.env.PI_CODING_AGENT_DIR = dir;
  process.env.HOME = join(dir, "home");
  process.env.USERPROFILE = join(dir, "home");
  mkdirSync(join(dir, "home"), { recursive: true });
  invalidateSessionListCache();
  invalidateProjectCache();
  resetSessionUiStateCacheForTests();
  const paths = new Set();
  const ids = new Set();
  t.after(async () => {
    globalThis.__piSessions = previousRegistry;
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousUserProfile;
    for (const id of ids) invalidateSessionPathCache(id);
    invalidateSessionListCache();
    invalidateProjectCache();
    resetSessionUiStateCacheForTests();
    await rm(dir, { recursive: true, force: true });
  });
  const project = (name) => {
    const path = join(dir, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const session = (cwd, { name, text = "hello", parentSession } = {}) => {
    const manager = SessionManager.create(cwd, undefined);
    if (parentSession) {
      // A fork-like child: SessionManager.forkFrom is the SDK path; for plain
      // fixtures we only need a header pointing at the source.
    }
    const user = manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
    const assistant = manager.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: `reply to ${text}` }],
      timestamp: Date.now(),
    });
    if (name) manager.appendSessionInfo(name);
    const id = manager.getSessionId();
    const path = manager.getSessionFile();
    assert.ok(id && path && existsSync(path), "fixture session is on disk");
    ids.add(id);
    paths.add(path);
    return { manager, id, path, cwd, user, assistant };
  };
  const postPreview = (selector, cwd) => previewRoute(
    new Request("http://localhost/api/sessions/relocate/preview", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ selector, cwd }),
    }),
  );
  const postExecute = (body) => executeRoute(
    new Request("http://localhost/api/sessions/relocate", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    }),
  );
  return { dir, project, session, postPreview, postExecute, ids, paths };
}

function jsonLines(path) {
  return readFileSync(path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
}

function rawLines(path) {
  return readFileSync(path, "utf8").trimEnd().split("\n");
}

test("preview is read-only and execute moves one session with its id, history and project", async (t) => {
  const { project, session, postPreview, postExecute, dir } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Alpha chat" });
  const before = readFileSync(parent.path, "utf8");

  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  assert.equal(previewRes.status, 200);
  assert.equal(previewRes.headers.get("cache-control"), "no-store");
  const { plan } = await previewRes.json();
  assert.equal(plan.targetCwd, b);
  assert.equal(plan.targetProjectKey, projectIdentityKey(b));
  assert.equal(plan.families.length, 1);
  const family = plan.families[0];
  assert.equal(family.status, "ready");
  assert.equal(family.rootSessionId, parent.id);
  assert.equal(family.newCwd, b);
  const member = family.members[0];
  assert.equal(member.oldPath, parent.path);
  assert.equal(member.newPath.startsWith(join(dir, "sessions")), true);
  assert.equal(member.newPath.endsWith(basename(parent.path)), true);
  assert.equal(existsSync(member.newPath), false, "preview writes no target");
  // Preview changed nothing.
  assert.equal(existsSync(parent.path), true);
  assert.equal(readFileSync(parent.path, "utf8"), before);

  const executeRes = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
    includeNote: false,
  });
  assert.equal(executeRes.status, 200);
  const result = await executeRes.json();
  assert.equal(result.moved.length, 1);
  assert.equal(result.moved[0].id, parent.id);
  assert.equal(result.moved[0].cwd, b);
  assert.equal(result.moved[0].projectKey, projectIdentityKey(b));
  assert.equal(result.moved[0].projectRoot, b);
  assert.equal(result.moved[0].path, member.newPath);
  assert.equal(existsSync(parent.path), false, "old file is removed");
  assert.equal(existsSync(member.newPath), true, "new file is at the target session dir");

  const newLines = rawLines(member.newPath);
  assert.equal(JSON.parse(newLines[0]).cwd, b);
  assert.equal(JSON.parse(newLines[0]).id, parent.id);
  const oldLines = before.trimEnd().split("\n");
  assert.deepEqual(newLines.slice(1), oldLines.slice(1), "entries stay byte-for-byte unchanged");
  assert.equal(newLines.some((line) => JSON.parse(line).customType === RELOCATE_NOTE_TYPE), false);

  const list = await (await getSessionList(new Request("http://localhost/api/sessions"))).json();
  const row = list.sessions.find((item) => item.id === parent.id);
  assert.ok(row);
  assert.equal(row.cwd, b);
  assert.equal(row.projectKey, projectIdentityKey(b));
  assert.equal((await listAllSessions()).some((item) => item.id === parent.id && item.cwd === b), true);
});

test("hidden note option appends one hidden custom_message per moved file, default off", async (t) => {
  const { project, session, postPreview, postExecute, dir } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Parent" });
  const side = createSideSession(parent.path, parent.manager.getLeafId());
  const parentLinesBefore = rawLines(parent.path);
  const sideLinesBefore = rawLines(side.path);

  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  const { plan } = await previewRes.json();
  const family = plan.families[0];
  assert.equal(family.members.length, 2, "root + side chat");
  assert.deepEqual(family.members.map((member) => member.kind).sort(), ["root", "side"]);

  const executeRes = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
    includeNote: true,
  });
  assert.equal(executeRes.status, 200);
  const result = await executeRes.json();
  assert.equal(result.moved.length, 2);
  const movedParent = result.moved.find((row) => row.id === parent.id);
  const movedSide = result.moved.find((row) => row.id === side.sessionId);
  assert.ok(movedParent && movedSide);
  assert.equal(movedSide.cwd, b);
  assert.equal(movedSide.path.startsWith(join(dir, "sessions")), true);

  const parentAfter = jsonLines(movedParent.path);
  assert.deepEqual(parentAfter.slice(1, -1), parentLinesBefore.slice(1).map((line) => JSON.parse(line)));
  const note = parentAfter.at(-1);
  assert.equal(note.type, "custom_message");
  assert.equal(note.customType, RELOCATE_NOTE_TYPE);
  assert.equal(note.display, false);
  assert.equal(note.parentId, parentAfter.at(-2).id);
  assert.match(note.content, /alpha/);
  assert.match(note.content, /beta/);
  assert.equal(typeof note.id, "string");

  const sideAfter = jsonLines(movedSide.path);
  assert.deepEqual(sideAfter.slice(1, -1), sideLinesBefore.slice(1).map((line) => JSON.parse(line)));
  const sideNote = sideAfter.at(-1);
  assert.equal(sideNote.customType, RELOCATE_NOTE_TYPE);
  assert.equal(sideNote.display, false);
  assert.equal(sideAfter[0].cwd, b);
  // Side metadata's parent id is unchanged, and its header parentSession points at the moved parent.
  const sideHeader = sideAfter[0];
  assert.equal(typeof sideHeader.parentSession, "string");
  assert.equal(sideAfter.find((entry) => entry.type === "custom" && entry.customType === "pi-web:side").data.parentSessionId, parent.id);
});

test("a running family is blocked at preview and refused at execute; an idle wrapper is shut down before moving", async (t) => {
  const { project, session, postPreview, postExecute } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Running" });
  let shutdownCalls = 0;
  let alive = true;
  const wrapper = {
    isAlive: () => alive,
    isRunning: () => true,
    sessionFile: parent.path,
    shutdown: async () => { shutdownCalls += 1; alive = false; },
    inner: { sessionManager: parent.manager },
  };
  const previousRegistry = globalThis.__piSessions;
  globalThis.__piSessions = new Map([[parent.id, wrapper]]);
  t.after(() => { globalThis.__piSessions = previousRegistry; });

  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  assert.equal(previewRes.status, 200);
  const { plan } = await previewRes.json();
  assert.equal(plan.families[0].status, "blocked");
  assert.ok(plan.families[0].blockers.includes("running"));
  assert.equal(shutdownCalls, 0, "preview does not close wrappers");

  const refused = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
  });
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, "plan-changed");
  assert.equal(shutdownCalls, 0);

  // Idle wrapper: allowed, closed before the file is written.
  wrapper.isRunning = () => false;
  let observedDuringShutdown = null;
  wrapper.shutdown = async () => {
    shutdownCalls += 1;
    observedDuringShutdown = { oldExists: existsSync(parent.path) };
    alive = false;
  };
  const ok = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
  });
  assert.equal(ok.status, 200);
  assert.equal(shutdownCalls, 1);
  assert.deepEqual(observedDuringShutdown, { oldExists: true }, "shutdown runs before the move");
});

test("parent-session references in forks and subagent metadata follow the moved path", async (t) => {
  const { project, session, postPreview, postExecute, dir } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Parent" });

  // A fork from the SDK: header.parentSession points at the parent path.
  const forkDir = project("fork-project");
  const fork = SessionManager.forkFrom(parent.path, forkDir);
  const forkId = fork.getSessionId();
  const forkPath = fork.getSessionFile();

  // A subagent child with the persisted metadata entry right after its header.
  const childCwd = project("child-cwd");
  const child = SessionManager.create(childCwd, undefined);
  child.appendCustomEntry("pi-web:subagent", {
    version: 1,
    parentSessionId: parent.id,
    parentSessionPath: parent.path,
    parentToolCallId: "call-1",
    profile: "general",
    description: "desc",
    task: "task",
    runInBackground: false,
    createdAt: new Date().toISOString(),
    resourceSnapshot: { appendSystemPrompt: [], tools: [], loadSkills: false, loadExtensions: false },
  });
  child.appendMessage({ role: "user", content: "child task", timestamp: Date.now() });
  const childId = child.getSessionId();
  const childPath = child.getSessionFile();
  // Persisted subagent sessions name their parent in the header too.
  const childLines = readFileSync(childPath, "utf8").trimEnd().split("\n");
  childLines[0] = JSON.stringify({ ...JSON.parse(childLines[0]), parentSession: parent.path });
  writeFileSync(childPath, childLines.join("\n") + "\n");

  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  const { plan } = await previewRes.json();
  const family = plan.families[0];
  assert.deepEqual(family.members.map((member) => member.sessionId).sort(), [parent.id, childId].sort(), "subagent child moves with the family");
  const forkRef = family.externalReferences?.find((ref) => ref.sessionId === forkId);
  assert.ok(forkRef, "fork reference is listed");
  assert.equal(forkRef.status, "would-update");

  const executeRes = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
  });
  assert.equal(executeRes.status, 200);
  const result = await executeRes.json();
  const movedParent = result.moved.find((row) => row.id === parent.id);
  const movedChild = result.moved.find((row) => row.id === childId);
  assert.ok(movedParent && movedChild);
  assert.equal(movedChild.cwd, b);
  assert.equal(existsSync(childPath), false, "subagent file moved too");
  const forkLines = jsonLines(forkPath);
  assert.equal(forkLines[0].parentSession, movedParent.path, "fork header points at the new parent path");
  const subagentLines = jsonLines(movedChild.path);
  const meta = subagentLines.find((entry) => entry.type === "custom" && entry.customType === "pi-web:subagent");
  assert.equal(meta.data.parentSessionPath, movedParent.path, "subagent metadata points at the new parent path");
  assert.ok(result.updatedReferences.includes(forkPath));
  assert.ok(result.updatedReferences.includes(movedChild.path));
  void dir;
});

test("project batch preview lists families, executes only selected ids, and transfers project UI state once the old project is empty", async (t) => {
  const { project, session, postPreview, postExecute, dir } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const one = session(a, { name: "One", text: "one" });
  const two = session(a, { name: "Two", text: "two" });

  const aKey = projectIdentityKey(a);
  const bKey = projectIdentityKey(b);
  await updateSessionUiState({ action: "pin-project", projectKey: aKey, root: a, pinned: true });
  await updateSessionUiState({ action: "rename-project", projectKey: aKey, name: "Alpha display" });

  const previewRes = await postPreview({ kind: "project", projectKey: projectIdentityKey(a), sourceRoot: a }, b);
  assert.equal(previewRes.status, 200);
  const { plan } = await previewRes.json();
  assert.equal(plan.families.length, 2);
  assert.deepEqual(plan.families.map((family) => family.rootSessionId).sort(), [one.id, two.id].sort());
  assert.ok(plan.families.every((family) => family.status === "ready" && family.newCwd === b));

  // Select only one family: old project still has the other session, so no UI state transfer.
  const firstExec = await postExecute({
    selector: { kind: "project", projectKey: projectIdentityKey(a), sourceRoot: a },
    cwd: b,
    rootSessionIds: [one.id],
  });
  assert.equal(firstExec.status, 200);
  const firstResult = await firstExec.json();
  assert.deepEqual(firstResult.moved.map((row) => row.id), [one.id]);
  let state = readSessionUiState();
  assert.equal(state.projects[aKey]?.pinnedAt !== undefined, true, "old project keeps its pin while sessions remain");
  assert.equal(state.projectNames?.[aKey], "Alpha display");

  // Move the remaining session: old project empties, so the project state transfers to b.
  const secondExec = await postExecute({
    selector: { kind: "project", projectKey: projectIdentityKey(a), sourceRoot: a },
    cwd: b,
    rootSessionIds: [two.id],
  });
  assert.equal(secondExec.status, 200);
  const secondResult = await secondExec.json();
  assert.deepEqual(secondResult.moved.map((row) => row.id), [two.id]);
  state = readSessionUiState();
  assert.equal(state.projects[aKey], undefined);
  assert.equal(state.projects[bKey]?.pinnedAt !== undefined, true);
  assert.equal(state.projects[bKey]?.root, b);
  assert.equal(state.projectNames?.[aKey], undefined);
  assert.equal(state.projectNames?.[bKey], "Alpha display");
  const after = await listAllSessions();
  assert.equal(after.filter((row) => row.projectKey === projectIdentityKey(a)).length, 0);
  assert.equal(after.filter((row) => row.projectKey === projectIdentityKey(b)).length, 2);
  void dir;
});

test("refusals: target overlap, cwd invalid, family member, plan-changed, security headers", async (t) => {
  const { project, session, postPreview, postExecute } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Parent" });

  mkdirSync(join(a, "sub"), { recursive: true });
  const overlap = await postPreview({ kind: "project", projectKey: projectIdentityKey(a), sourceRoot: a }, join(a, "sub"));
  assert.equal(overlap.status, 400);
  assert.equal((await overlap.json()).code, "target-overlap");
  const same = await postPreview({ kind: "project", projectKey: projectIdentityKey(a), sourceRoot: a }, a);
  assert.equal(same.status, 400);

  for (const cwd of ["", "relative/path", join(b, "missing")]) {
    const invalid = await postPreview({ kind: "session", id: parent.id }, cwd);
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "cwd-invalid");
  }

  const side = createSideSession(parent.path, parent.manager.getLeafId());
  const familyMember = await postPreview({ kind: "session", id: side.sessionId }, b);
  assert.equal(familyMember.status, 409);
  assert.equal((await familyMember.json()).code, "family-member");

  const missing = await postPreview({ kind: "session", id: "no-such-session" }, b);
  assert.equal(missing.status, 404);

  const noContentType = await previewRoute(new Request("http://localhost/api/sessions/relocate/preview", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "text/plain" },
    body: "{}",
  }));
  assert.equal(noContentType.status, 415);
  const crossOrigin = await previewRoute(new Request("http://localhost/api/sessions/relocate/preview", {
    method: "POST",
    headers: { host: "localhost", "Content-Type": "application/json", Origin: "http://evil.example" },
    body: JSON.stringify({ selector: { kind: "session", id: parent.id }, cwd: b }),
  }));
  assert.equal(crossOrigin.status, 403);

  const emptySelection = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [],
  });
  assert.equal(emptySelection.status, 400);

  // An unknown id is a changed plan.
  const changed = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: ["some-other-id"],
  });
  assert.equal(changed.status, 409);
  const changedBody = await changed.json();
  assert.equal(changedBody.code, "plan-changed");
  assert.ok(changedBody.plan);
});

test("a target file conflict is refused before any write", async (t) => {
  const { project, session, postPreview, postExecute } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Parent" });
  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  const { plan } = await previewRes.json();
  const newPath = plan.families[0].members[0].newPath;
  assert.ok(newPath);
  mkdirSync(dirname(newPath), { recursive: true });
  writeFileSync(newPath, "not the target content");
  const executeRes = await postExecute({
    selector: { kind: "session", id: parent.id },
    cwd: b,
    rootSessionIds: [parent.id],
  });
  assert.equal(executeRes.status, 409);
  assert.equal((await executeRes.json()).code, "plan-changed");
  assert.equal(existsSync(parent.path), true, "old file still there");
});

test("project preview blocks worktree sessions outside the project root", async (t) => {
  const { project, session, postPreview, dir } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const main = session(a, { name: "Main", text: "main" });
  // A removed worktree session: the repo exists, its <repo>-worktrees/<dir> folder is gone.
  const repo = project("wt-repo");
  mkdirSync(join(repo, ".git"), { recursive: true });
  const goneWorktree = join(`${repo}-worktrees`, "gone");
  const wtManager = SessionManager.create(goneWorktree, undefined);
  wtManager.appendMessage({ role: "user", content: "wt", timestamp: Date.now() });
  const wtId = wtManager.getSessionId();
  mkdirSync(join(repo, ".git"), { recursive: true });
  // Keep the repo's session too so both belong to the project group.
  const repoSession = session(repo, { name: "Repo", text: "repo" });
  const wtPreview = await postPreview({ kind: "project", projectKey: projectIdentityKey(repo), sourceRoot: repo }, b);
  assert.equal(wtPreview.status, 200);
  const wtPlan = (await wtPreview.json()).plan;
  const wtFamily = wtPlan.families.find((family) => family.rootSessionId === wtId);
  assert.ok(wtFamily, "worktree family is listed in the preview");
  assert.equal(wtFamily.status, "blocked");
  assert.ok(wtFamily.blockers.includes("outside-project"));
  assert.equal(wtFamily.newCwd, null);
  const repoFamily = wtPlan.families.find((family) => family.rootSessionId === repoSession.id);
  assert.equal(repoFamily.status, "ready");
  void main;
  void dir;
});

test("an external fork that is running blocks only the family it references", async (t) => {
  const { project, session, postPreview, postExecute } = await scratch(t);
  const a = project("alpha");
  const b = project("beta");
  const parent = session(a, { name: "Parent" });
  const fork = SessionManager.forkFrom(parent.path, project("fork-cwd"));
  const forkId = fork.getSessionId();
  const forkPath = fork.getSessionFile();
  const previousRegistry = globalThis.__piSessions;
  globalThis.__piSessions = new Map([[forkId, {
    isAlive: () => true,
    isRunning: () => true,
    sessionFile: forkPath,
    shutdown: async () => {},
    inner: { sessionManager: fork },
  }]]);
  t.after(() => { globalThis.__piSessions = previousRegistry; });
  const previewRes = await postPreview({ kind: "session", id: parent.id }, b);
  const { plan } = await previewRes.json();
  assert.ok(plan.families[0].blockers.includes("referencing-running"));
  const refused = await postExecute({ selector: { kind: "session", id: parent.id }, cwd: b, rootSessionIds: [parent.id] });
  assert.equal(refused.status, 409);
  assert.equal(existsSync(parent.path), true);
});
