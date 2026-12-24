import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { projectIdentityKey } = await jiti.import("./project-identity.ts");
const {
  getProjectActivity,
  getRecentProjects,
  initialProjectRoot,
} = await jiti.import("./project-groups.ts");

function session(id, projectRoot, modified) {
  return {
    id,
    path: `${id}.jsonl`,
    cwd: projectRoot,
    projectRoot,
    projectKey: projectIdentityKey(projectRoot, "win32"),
    created: modified,
    modified,
    messageCount: 1,
    firstMessage: id,
  };
}

test("Windows path variants form one recent project using the newest display path", () => {
  const older = session("older", "C:\\Users\\Alex\\Project\\Study\\ELM", "2026-08-12T00:00:00.000Z");
  const newer = session("newer", "c:/users/ALEX/project/study/elm", "2026-08-13T00:00:00.000Z");

  assert.deepEqual(getRecentProjects([older, newer]), [{
    key: older.projectKey,
    root: newer.projectRoot,
  }]);
});

test("running and unread counts aggregate under the stable project identity", () => {
  const first = session("first", "C:\\Users\\Alex\\Project", "2026-08-12T00:00:00.000Z");
  const second = session("second", "c:/users/alex/project/", "2026-08-13T00:00:00.000Z");

  const activity = getProjectActivity(
    [first, second],
    new Set(["first", "second"]),
    new Set(["second"]),
  );

  assert.deepEqual(activity.get(first.projectKey), { running: 2, unread: 1 });
  assert.equal(activity.size, 1);
});

test("a new tab waits for the details while a summary row carries its file's mtime", () => {
  const worked = session("worked", "/work/acme", "2026-12-23T10:00:00.000Z");
  // Opened in another tab: its file changed now, its last message is days old.
  const lookedAt = { ...session("looked", "/work/mobile", "2026-12-23T11:00:00.000Z"), detailsPending: true };
  assert.equal(initialProjectRoot([worked, lookedAt], false), null);
  // Details that failed leave the summary to choose from.
  assert.equal(initialProjectRoot([worked, lookedAt], true), "/work/mobile");
  const hydrated = { ...lookedAt, modified: "2026-12-20T12:00:00.000Z", detailsPending: undefined };
  assert.equal(initialProjectRoot([worked, hydrated], false), "/work/acme");
  assert.equal(initialProjectRoot([], false), null);
});
