import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: {
    "@": path.resolve(import.meta.dirname, ".."),
  },
});

const {
  extractSessionFileFromArgv,
  extractSessionIdFromFilePath,
  parseProcCmdline,
  scanProcForExternalSessions,
  EXTERNAL_SESSION_BLOCKED_COMMANDS,
} = await jiti.import("./external-running-sessions.ts");

test("extractSessionFileFromArgv matches --session forms strictly inside sessionsDir", () => {
  const root = "/home/user/.pi/agent/sessions";
  const valid = "/home/user/.pi/agent/sessions/--proj--/2026-12-08T22-34-55-432Z_01a257cb-ac48-767e-bec1-d460a82c0d85.jsonl";

  assert.equal(
    extractSessionFileFromArgv(["orca-provider-exec", "--", "pi", "--mode", "rpc", "--session", valid], root),
    valid,
  );
  assert.equal(
    extractSessionFileFromArgv(["pi", `--session=${valid}`], root),
    valid,
  );
  assert.equal(
    extractSessionFileFromArgv(["pi", "--session", "/tmp/other.jsonl"], root),
    null,
  );
  assert.equal(
    extractSessionFileFromArgv(["pi", "--session", `${root}/../evil.jsonl`], root),
    null,
  );
  assert.equal(
    extractSessionFileFromArgv(["pi", "--session", `${root}/not-jsonl.txt`], root),
    null,
  );
  // Relative --session paths resolve against the external process's cwd, never pi-web's cwd.
  assert.equal(
    extractSessionFileFromArgv(
      ["pi", "--session", ".pi/agent/sessions/--proj--/2026-12-08T22-34-55-432Z_01a257cb-ac48-767e-bec1-d460a82c0d85.jsonl"],
      root,
      "/home/user",
    ),
    valid,
  );
  assert.equal(
    extractSessionFileFromArgv(
      ["pi", "--session", ".pi/agent/sessions/--proj--/2026-12-08T22-34-55-432Z_01a257cb-ac48-767e-bec1-d460a82c0d85.jsonl"],
      root,
    ),
    null,
  );
});

test("extractSessionIdFromFilePath parses standard UUID filenames and falls back to header", () => {
  assert.equal(
    extractSessionIdFromFilePath("/srv/sessions/--a--/2026-12-08T22-34-55-432Z_01a257cb-ac48-767e-bec1-d460a82c0d85.jsonl"),
    "01a257cb-ac48-767e-bec1-d460a82c0d85",
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-id-"));
  try {
    const customFile = path.join(tmp, "custom.jsonl");
    fs.writeFileSync(
      customFile,
      `${JSON.stringify({ type: "session", version: 3, id: "custom-session-123", timestamp: "2026-12-09T00:00:00.000Z", cwd: tmp })}\n`,
    );
    assert.equal(extractSessionIdFromFilePath(customFile), "custom-session-123");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseProcCmdline splits NUL-delimited argv buffers", () => {
  const buf = Buffer.from("pi\0--mode\0rpc\0--session\0/a/b.jsonl\0");
  assert.deepEqual(parseProcCmdline(buf), ["pi", "--mode", "rpc", "--session", "/a/b.jsonl"]);
  assert.deepEqual(parseProcCmdline(Buffer.alloc(0)), []);
});

test("scanProcForExternalSessions finds active external pi processes and skips selfPid", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-ext-proc-"));
  try {
    const sessionsDir = path.join(tmp, "sessions");
    const projectDir = path.join(sessionsDir, "--proj--");
    fs.mkdirSync(projectDir, { recursive: true });
    const s1 = path.join(projectDir, "2026-12-08T22-34-55-432Z_01a257cb-ac48-767e-bec1-d460a82c0d85.jsonl");
    const s2 = path.join(projectDir, "2026-12-08T22-35-00-000Z_01a257cb-ac48-767e-bec1-d460a82c0d86.jsonl");
    fs.writeFileSync(s1, '{"type":"session","id":"01a257cb-ac48-767e-bec1-d460a82c0d85"}\n');
    fs.writeFileSync(s2, '{"type":"session","id":"01a257cb-ac48-767e-bec1-d460a82c0d86"}\n');

    const procDir = path.join(tmp, "proc");
    // External Orca-wrapped pi process (PID 1001)
    fs.mkdirSync(path.join(procDir, "1001"), { recursive: true });
    fs.writeFileSync(
      path.join(procDir, "1001", "cmdline"),
      ["orca-provider-exec", "--", "/usr/bin/pi", "--mode", "rpc", "--session", s1, ""].join("\0"),
    );
    // Self PID (1002) should be ignored
    fs.mkdirSync(path.join(procDir, "1002"), { recursive: true });
    fs.writeFileSync(
      path.join(procDir, "1002", "cmdline"),
      ["node", "pi-web", "--session", s2, ""].join("\0"),
    );
    // Unrelated process (PID 1003)
    fs.mkdirSync(path.join(procDir, "1003"), { recursive: true });
    fs.writeFileSync(path.join(procDir, "1003", "cmdline"), ["bash", ""].join("\0"));

    // Relative --session path resolved via /proc/<pid>/cwd (PID 1004)
    const s3 = path.join(projectDir, "2026-12-08T22-36-00-000Z_01a257cb-ac48-767e-bec1-d460a82c0d87.jsonl");
    fs.writeFileSync(s3, '{"type":"session","id":"01a257cb-ac48-767e-bec1-d460a82c0d87"}\n');
    fs.mkdirSync(path.join(procDir, "1004"), { recursive: true });
    fs.writeFileSync(
      path.join(procDir, "1004", "cmdline"),
      ["pi", "--session", path.join("sessions", "--proj--", path.basename(s3)), ""].join("\0"),
    );
    fs.symlinkSync(tmp, path.join(procDir, "1004", "cwd"));

    const found = scanProcForExternalSessions(sessionsDir, { procDir, selfPid: 1002 });
    assert.equal(found.size, 2);
    assert.equal(found.has("01a257cb-ac48-767e-bec1-d460a82c0d85"), true);
    assert.equal(found.has("01a257cb-ac48-767e-bec1-d460a82c0d86"), false);
    assert.equal(found.has("01a257cb-ac48-767e-bec1-d460a82c0d87"), true);
    assert.equal(found.get("01a257cb-ac48-767e-bec1-d460a82c0d85").filePath, s1);
    assert.equal(found.get("01a257cb-ac48-767e-bec1-d460a82c0d87").filePath, s3);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("EXTERNAL_SESSION_BLOCKED_COMMANDS covers JSONL-mutating commands and allows read-only ones", () => {
  for (const cmd of ["prompt", "steer", "follow_up", "bash", "compact", "navigate_tree"]) {
    assert.equal(EXTERNAL_SESSION_BLOCKED_COMMANDS.has(cmd), true, cmd);
  }
  for (const cmd of ["get_state", "get_commands", "get_tools", "get_messages"]) {
    assert.equal(EXTERNAL_SESSION_BLOCKED_COMMANDS.has(cmd), false, cmd);
  }
});
