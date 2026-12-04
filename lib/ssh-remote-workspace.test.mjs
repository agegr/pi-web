import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  SSH_CONFLICT_EXIT,
  SSH_SKIP_EXIT,
  SSH_REMOTE_ENTRY_TYPE,
  hostOf,
  joinRemote,
  pushFileOverSsh,
  readSessionSshWorkspace,
  readSshRemoteConfig,
  sshEndpointOf,
  remoteDirectoryFor,
  resolveSshTarget,
  remoteUploadCommand,
} = await jiti.import("./ssh-remote-workspace.ts");

const entry = (data) => ({ type: "custom", customType: SSH_REMOTE_ENTRY_TYPE, data, id: "e", parentId: null, timestamp: "2026-12-04T00:00:00.000Z" });
const connected = (cwd = "/srv/training", command = "ssh yiqun@10.6.32.12") => ({
  version: 1,
  connected: true,
  command,
  cwd,
  routeRemoteTools: true,
});

test("a session's newest SSH record says where its workspace is, and nothing else reads as remote", () => {
  // No record, or a record from another extension, is a local workspace.
  assert.equal(readSessionSshWorkspace([]), null);
  assert.equal(readSessionSshWorkspace([{ type: "custom", customType: "other", data: { version: 1 }, id: "x" }]), null);

  const remote = readSessionSshWorkspace([entry(connected())], {});
  assert.equal(remote.command, "ssh yiqun@10.6.32.12");
  assert.equal(remote.cwd, "/srv/training");
  assert.equal(remote.endpoint, "yiqun@10.6.32.12");

  // The newest record wins, and disconnecting is a local workspace again.
  assert.equal(readSessionSshWorkspace([entry(connected("/old")), entry({ version: 1, connected: false })]), null);
  assert.equal(readSessionSshWorkspace([entry({ version: 1, connected: false }), entry(connected("/new"))]).cwd, "/new");

  // Tunnel mode leaves pi's tools local: an upload belongs on this machine.
  assert.equal(readSessionSshWorkspace([entry({ ...connected(), routeRemoteTools: false })]), null);
  // A record of another version, or one missing the workspace, is not trusted.
  assert.equal(readSessionSshWorkspace([entry({ version: 2, connected: true, command: "ssh a@b", cwd: "/x" })]), null);
  assert.equal(readSessionSshWorkspace([entry({ version: 1, connected: true, command: "ssh a@b" })]), null);
});

test("only an endpoint the extension recorded can be written to", () => {
  const config = { "yiqun@10.6.32.12:22": { sshCommand: "ssh yiqun@10.6.32.12", note: "GPU box" } };
  const workspace = { endpoint: "yiqun@10.6.32.12", command: "ssh yiqun@10.6.32.12", cwd: "/srv/training" };

  const target = resolveSshTarget(workspace, config);
  assert.deepEqual(target.argv, ["ssh", "yiqun@10.6.32.12"]);
  assert.equal(target.endpoint, "yiqun@10.6.32.12:22");

  // An endpoint no config entry has is refused, whatever the request claims.
  assert.deepEqual(resolveSshTarget({ ...workspace, command: "ssh evil@other.example" }, config), { refusal: "not-a-recorded-endpoint" });
  // So is anything that is not a plain `ssh …` line: no shell is involved.
  assert.deepEqual(resolveSshTarget({ ...workspace, command: "scp yiqun@10.6.32.12" }, config), { refusal: "not-an-ssh-command" });
  assert.deepEqual(resolveSshTarget({ ...workspace, command: "ssh $(echo yiqun@10.6.32.12)" }, config), { refusal: "not-an-ssh-command" });
  // Quoted options keep their words: they go to ssh as arguments, never through a shell.
  const quoted = resolveSshTarget(
    { endpoint: "x", command: "ssh -i ~/.ssh/id ed25519 -p 2202 'me@host name' -o ProxyJump=a@b", cwd: "/srv" },
    { k: { sshCommand: "ssh -i ~/.ssh/id ed25519 -p 2202 'me@host name' -o ProxyJump=a@b" } },
  );
  assert.deepEqual(quoted.argv, ["ssh", "-i", "~/.ssh/id", "ed25519", "-p", "2202", "me@host name", "-o", "ProxyJump=a@b"]);
});

test("the endpoint's label and its host come from the record, not from a request", () => {
  const config = { "yewei@trux:2202": { sshCommand: "ssh -p 2202 yewei@trux" } };
  assert.equal(sshEndpointOf("ssh -p 2202 yewei@trux", config), "yewei@trux:2202");
  assert.equal(sshEndpointOf("ssh other@host", config), undefined);
  // Without a config key, the host is read off the line for display only.
  assert.equal(hostOf("ssh -p 2202 -i ~/.ssh/id yewei@trux"), "yewei@trux");
  assert.equal(hostOf("ssh yewei@trux"), "yewei@trux");
});

test("the config is read from pi's agent dir, and an unreadable one is no config", () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ssh-config-")));
  const agentDir = path.join(base, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  assert.deepEqual(readSshRemoteConfig(agentDir), {});

  fs.writeFileSync(
    path.join(agentDir, "ssh-remote-config.json"),
    JSON.stringify({ activeEndpoint: "a@b:22", endpoints: { "a@b:22": { sshCommand: "ssh a@b", remoteCwd: "/srv", note: "box" }, bad: 7 } }),
  );
  assert.deepEqual(readSshRemoteConfig(agentDir), { "a@b:22": { sshCommand: "ssh a@b", note: "box" } });

  fs.writeFileSync(path.join(agentDir, "ssh-remote-config.json"), "{ not json");
  assert.deepEqual(readSshRemoteConfig(agentDir), {});
  fs.rmSync(base, { recursive: true, force: true });
});

test("an upload lands in the session's remote workspace, and nowhere else", () => {
  assert.equal(remoteDirectoryFor("/work/alpha", "/work/alpha", "/srv/training"), "/srv/training");
  assert.equal(remoteDirectoryFor("/work/alpha/", "/work/alpha", "/srv/training/"), "/srv/training");
  assert.equal(remoteDirectoryFor("/work/alpha/data/in", "/work/alpha", "/srv/training"), "/srv/training/data/in");
  // Outside the session's own folder: nothing maps.
  assert.equal(remoteDirectoryFor("/work/beta", "/work/alpha", "/srv/training"), null);
  assert.equal(remoteDirectoryFor("/work/alphabets", "/work/alpha", "/srv/training"), null);
  // A Windows local root still maps onto the POSIX remote one.
  assert.equal(remoteDirectoryFor("C:\\work\\alpha\\data", "C:\\work\\alpha", "/srv/training"), "/srv/training/data");
  // A relative remote workspace is not a path to write into.
  assert.equal(remoteDirectoryFor("/work/alpha", "/work/alpha", "~"), null);

  assert.equal(joinRemote("/srv/training", "a/b.txt"), "/srv/training/a/b.txt");
  assert.equal(joinRemote("/srv/training/", "a//b.txt"), "/srv/training/a/b.txt");
});

test("the remote command quotes every path and refuses an existing one before writing", () => {
  // The folders first, then the bytes into the file; every path is one word of
  // the remote shell, quoted only where it needs to be.
  assert.equal(
    remoteUploadCommand("/srv/training", "data/run 1.csv", "overwrite"),
    "mkdir -p /srv/training/data && { cat > '/srv/training/data/run 1.csv'; }",
  );
  assert.ok(
    remoteUploadCommand("/srv", "a/b/c.txt", "overwrite").includes("mkdir -p /srv/a/b"),
    "a safe path needs no quotes",
  );

  // An existing path is refused before cat reads anything: no bytes go out, and
  // no file is ever written over.
  const error = remoteUploadCommand("/srv/training", "a.txt", "error");
  assert.ok(error.includes(`test -e /srv/training/a.txt && exit ${SSH_CONFLICT_EXIT}`));
  assert.ok(error.indexOf("test -e") < error.indexOf("cat >"), "refuse first, then write");
  const skip = remoteUploadCommand("/srv/training", "a.txt", "skip");
  assert.ok(skip.includes(`test -e /srv/training/a.txt && exit ${SSH_SKIP_EXIT}`), "an existing path is left alone");

  // What a hostile name cannot do: it stays one quoted word, and the command
  // stays mkdir then cat. A `'` only closes the quoting to reopen it escaped.
  const nasty = remoteUploadCommand("/srv", "x'; touch.txt", "overwrite");
  assert.equal(nasty, "mkdir -p /srv && { cat > '/srv/x'\\''; touch.txt'; }");
  assert.equal(nasty.split("&&").length, 2, "nothing else runs on the far machine");
});

/** A child process that behaves like ssh enough to check what we ran and sent. */
function fakeSpawn({ exitCode = 0, stderr = "", onSpawn, hang = false } = {}) {
  const seen = { argv: null, stdin: null, killed: false };
  return {
    seen,
    spawn: (_file, argv) => {
      const child = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.end = (chunk) => { seen.stdin = Buffer.from(chunk); };
      child.stdin.on = child.stdin.addListener.bind(child.stdin);
      child.stderr = new EventEmitter();
      child.stderr.on = child.stderr.addListener.bind(child.stderr);
      child.kill = () => { seen.killed = true; };
      seen.argv = argv;
      if (onSpawn) onSpawn(child);
      // `hang` is an endpoint that never answers: no exit, until the push gives up.
      if (hang) return child;
      setImmediate(() => {
        if (stderr) child.stderr.emit("data", Buffer.from(stderr));
        child.emit("close", exitCode);
      });
      return child;
    },
  };
}

test("the push runs the recorded command with BatchMode and reads the exit status", async () => {
  const target = { endpoint: "a@b:22", command: "ssh a@b", cwd: "/srv", argv: ["ssh", "a@b"] };
  const fake = fakeSpawn();
  const result = await pushFileOverSsh(target, "cat > '/srv/x'", Buffer.from("hello"), { spawnImpl: fake.spawn });
  assert.deepEqual(result, { outcome: "ok" });
  assert.deepEqual(fake.seen.argv, ["a@b", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "cat > '/srv/x'"]);
  assert.equal(fake.seen.stdin.toString(), "hello");

  // The two statuses the remote command can leave have names of their own.
  const clash = fakeSpawn({ exitCode: SSH_CONFLICT_EXIT });
  assert.deepEqual(await pushFileOverSsh(target, "…", Buffer.from("x"), { spawnImpl: clash.spawn }), { outcome: "exists" });
  const passed = fakeSpawn({ exitCode: SSH_SKIP_EXIT });
  assert.deepEqual(await pushFileOverSsh(target, "…", Buffer.from("x"), { spawnImpl: passed.spawn }), { outcome: "skipped" });

  // Any other failure says what ssh said, and where.
  const failed = fakeSpawn({ exitCode: 255, stderr: "ssh: connect to host b port 22: Connection refused\n" });
  const bad = await pushFileOverSsh(target, "…", Buffer.from("x"), { spawnImpl: failed.spawn });
  assert.equal(bad.outcome, "error");
  assert.match(bad.error, /Connection refused/);
  assert.match(bad.error, /\(a@b:22\)/);

  // A connection that never answers is cut rather than left hanging.
  const slow = fakeSpawn({ hang: true });
  const timed = await pushFileOverSsh(target, "…", Buffer.from("x"), { spawnImpl: slow.spawn, timeoutMs: 20 });
  assert.equal(timed.outcome, "error");
  assert.match(timed.error, /timed out/);
  assert.equal(slow.seen.killed, true);
});
