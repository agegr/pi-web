// Which session an upload belongs to another machine — and what happens when it
// says so but this server cannot act on that. The branches are the ones the
// review of #1971 turned up: a record still only in the live wrapper, a record
// whose endpoint was never saved, and a session that is not known at all.

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, interopDefault: true });
const { resolveRemoteUploadWorkspace } = await jiti.import("./ssh-remote-upload.ts");
const { invalidateSessionListCache, invalidateSessionPathCache } = await jiti.import("./session-reader.ts");

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ssh-upload-")));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousRegistry = globalThis.__piSessions;
process.env.PI_CODING_AGENT_DIR = path.join(base, "agent");
fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });

test.after(() => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  globalThis.__piSessions = previousRegistry;
  fs.rmSync(base, { recursive: true, force: true });
});

const ENDPOINT = "testuser@example.invalid:22";
const COMMAND = "ssh testuser@example.invalid";

/** The endpoints the extension saved; without one, nothing may be written. */
function writeConfig(endpoints = { [ENDPOINT]: { sshCommand: COMMAND } }) {
  fs.writeFileSync(path.join(process.env.PI_CODING_AGENT_DIR, "ssh-remote-config.json"), JSON.stringify({ endpoints }));
}

const stateEntry = (cwd = "/remote/work", command = COMMAND, connected = true) => ({
  type: "custom",
  customType: "pi-ssh-remote-state",
  id: "c1",
  parentId: null,
  timestamp: "2026-12-04T00:00:00.000Z",
  data: { version: 1, connected, command, cwd, routeRemoteTools: true },
});

/** A live wrapper: what the app holds in memory, file or no file. */
function liveWrapper(id, entries, cwd = "/local/work") {
  globalThis.__piSessions = new Map([[id, {
    isAlive: () => true,
    isRunning: () => false,
    inner: {
      sessionManager: {
        getHeader: () => ({ type: "session", id, cwd, timestamp: "2026-12-04T00:00:00.000Z" }),
        getEntries: () => entries,
        getLeafId: () => entries[entries.length - 1]?.id ?? null,
        getTree: () => [],
        getSessionName: () => undefined,
        getSessionFile: () => path.join(base, "not-persisted.jsonl"),
      },
    },
    sessionFile: path.join(base, "not-persisted.jsonl"),
    sessionId: id,
    cwd,
  }]]);
}

/** A session on disk, as pi writes it. */
function diskSession(cwd = "/local/work", entries = []) {
  const id = crypto.randomUUID();
  const header = { type: "session", version: 3, id, timestamp: "2026-12-04T00:00:00.000Z", cwd };
  const dir = path.join(process.env.PI_CODING_AGENT_DIR, "sessions", cwd.replace(/[/\\]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `2026-12-04T00-00-00-000_${id}.jsonl`);
  fs.writeFileSync(file, [header, ...entries].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  invalidateSessionListCache();
  return { id, file };
}

test("a session whose record is only in the live wrapper is remote", async () => {
  writeConfig();
  const id = "live-only-ssh-session";
  liveWrapper(id, [stateEntry()]);
  try {
    const decision = await resolveRemoteUploadWorkspace(id);
    assert.equal(decision.kind, "remote");
    assert.deepEqual(decision.workspace.target.argv, ["ssh", "testuser@example.invalid"]);
    assert.equal(decision.workspace.target.endpoint, ENDPOINT);
    assert.equal(decision.workspace.sessionCwd, "/local/work");
  } finally {
    globalThis.__piSessions = previousRegistry;
  }
});

test("the live record wins over the file: disconnecting makes it local again", async () => {
  writeConfig();
  const session = diskSession("/local/work", [stateEntry()]);
  liveWrapper(session.id, [stateEntry(), { ...stateEntry(), id: "c2", data: { version: 1, connected: false } }]);
  try {
    assert.equal((await resolveRemoteUploadWorkspace(session.id)).kind, "local");
  } finally {
    globalThis.__piSessions = previousRegistry;
    invalidateSessionPathCache(session.id);
  }
});

test("a session on disk with a saved endpoint is remote", async () => {
  writeConfig();
  const session = diskSession("/local/work", [stateEntry("/remote/work")]);
  try {
    const decision = await resolveRemoteUploadWorkspace(session.id);
    assert.equal(decision.kind, "remote");
    assert.equal(decision.workspace.target.cwd, "/remote/work");
    assert.equal(decision.workspace.sessionCwd, "/local/work");
  } finally {
    invalidateSessionPathCache(session.id);
  }
});

test("a recorded endpoint this server does not have is a refusal, never a local write", async () => {
  writeConfig({});
  const session = diskSession("/local/work", [stateEntry()]);
  try {
    const decision = await resolveRemoteUploadWorkspace(session.id);
    assert.equal(decision.kind, "refusal");
    assert.match(decision.reason, /not in the extension's saved endpoints/);
  } finally {
    invalidateSessionPathCache(session.id);
  }
});

test("a record whose command is not a plain ssh line is a refusal too", async () => {
  writeConfig({ [ENDPOINT]: { sshCommand: "ssh $(echo testuser@example.invalid)" } });
  const session = diskSession("/local/work", [stateEntry("/remote/work", "ssh $(echo testuser@example.invalid)")]);
  try {
    const decision = await resolveRemoteUploadWorkspace(session.id);
    assert.equal(decision.kind, "refusal");
    assert.match(decision.reason, /not a plain `ssh …` command/);
  } finally {
    invalidateSessionPathCache(session.id);
  }
});

test("a session without a folder of its own cannot be mapped, and says so", async () => {
  writeConfig();
  const id = "header-without-cwd";
  globalThis.__piSessions = new Map([[id, {
    isAlive: () => true,
    isRunning: () => false,
    inner: {
      sessionManager: {
        getHeader: () => ({ type: "session", id, timestamp: "2026-12-04T00:00:00.000Z" }),
        getEntries: () => [stateEntry()],
        getLeafId: () => "c1",
        getTree: () => [],
        getSessionName: () => undefined,
        getSessionFile: () => path.join(base, "no-cwd.jsonl"),
      },
    },
    sessionFile: path.join(base, "no-cwd.jsonl"),
    sessionId: id,
    cwd: "",
  }]]);
  try {
    const decision = await resolveRemoteUploadWorkspace(id);
    assert.equal(decision.kind, "refusal");
    assert.match(decision.reason, /own folder is not recorded/);
  } finally {
    globalThis.__piSessions = previousRegistry;
  }
});

test("a session this server does not know uploads locally, as any upload does", async () => {
  writeConfig();
  const decision = await resolveRemoteUploadWorkspace(crypto.randomUUID());
  assert.deepEqual(decision, { kind: "local" });
});
