import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { MIN_LENGTH } from "../bin/web-password.js";

const dir = mkdtempSync(join(tmpdir(), "web-password-"));
after(() => rmSync(dir, { recursive: true, force: true }));
process.env.PI_CODING_AGENT_DIR = dir;
delete process.env.PI_WEB_PASSWORD;
delete process.env.PI_WEB_HOSTNAME;

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const { currentWebPassword, holdWebPassword, onWebPasswordChange, removeWebPassword, saveWebPassword } = await jiti.import("./web-password.ts");
const { WEB_PASSWORD_MIN_LENGTH } = await jiti.import("./phone-access/types.ts");
const { hasValidWebSession } = await jiti.import("./web-auth.ts");
const { PUT, DELETE } = await jiti.import("../app/api/web-auth/password/route.ts");
const { NextRequest } = await import("next/server.js");

const file = join(dir, "pi-web-password");
const command = (args, input) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../bin/pi-web.js", import.meta.url)), "set-password", ...args], { input, encoding: "utf8", env: process.env });
  return { status, text: (stdout + stderr).trim() };
};
const put = (password) => PUT(new NextRequest("http://127.0.0.1:30141/api/web-auth/password", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) }));

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  removeWebPassword();
});

test("the variable wins over the stored password, an empty one does not", () => {
  assert.equal(currentWebPassword(), null);
  saveWebPassword("the stored one");
  assert.deepEqual(currentWebPassword(), { value: "the stored one", source: "stored" });
  process.env.PI_WEB_PASSWORD = "the other";
  assert.deepEqual(currentWebPassword(), { value: "the other", source: "environment" });
  process.env.PI_WEB_PASSWORD = "";
  assert.equal(currentWebPassword().value, "the stored one");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("a running server takes what set-password writes, and tells who listens", () => {
  let told = 0;
  onWebPasswordChange("test", () => { told++; });
  assert.deepEqual(command(["--check"]), { status: 1, text: "No password is set." });
  assert.equal(command([], "short").status, 1);
  assert.equal(command([], "two\nlines of it").status, 1);
  assert.ok(!existsSync(file));
  assert.equal(command([], "from the shell\n").status, 0);
  assert.equal(currentWebPassword().value, "from the shell");
  assert.equal(told, 1);
  currentWebPassword();
  assert.equal(told, 1);
  assert.equal(readFileSync(file, "utf8"), "from the shell");
  assert.equal(command(["--check"]).status, 0);
  // Written by hand, with the editor's line break.
  writeFileSync(file, "by hand, longer\n");
  assert.equal(currentWebPassword().value, "by hand, longer");
  assert.equal(told, 2);
});

test("a password file that cannot be read fails the request; it does not open the server", { skip: process.platform === "win32" || process.getuid() === 0 }, () => {
  writeFileSync(file, "unreadable one", { mode: 0o000 });
  assert.throws(() => currentWebPassword(), { code: "EACCES" });
});

test("while phone access runs, a deleted or emptied file does not lift the password", () => {
  saveWebPassword("the stored one");
  holdWebPassword(true);
  rmSync(file);
  assert.equal(currentWebPassword().value, "the stored one");
  writeFileSync(file, "\n");
  assert.equal(currentWebPassword().value, "the stored one");
  saveWebPassword("the next one");
  assert.equal(currentWebPassword().value, "the next one");
  rmSync(file);
  holdWebPassword(false);
  assert.equal(currentWebPassword(), null);
});

test("nor does it on a server that other devices reach", (t) => {
  t.after(() => { delete process.env.PI_WEB_HOSTNAME; });
  process.env.PI_WEB_HOSTNAME = "0.0.0.0";
  assert.equal(currentWebPassword(), null, "none was set: as before");
  saveWebPassword("the stored one");
  rmSync(file);
  assert.equal(currentWebPassword().value, "the stored one");
  saveWebPassword("the next one");
  assert.equal(currentWebPassword().value, "the next one");
  process.env.PI_WEB_HOSTNAME = "127.0.0.1";
  rmSync(file);
  assert.equal(currentWebPassword(), null);
});

test("Settings sets a password and stays signed in with it", async () => {
  assert.equal(WEB_PASSWORD_MIN_LENGTH, MIN_LENGTH);
  const short = await put("short");
  assert.deepEqual([short.status, (await short.json()).reason], [400, "too-short"]);
  const response = await put("a new password");
  assert.equal(response.status, 200);
  assert.ok(hasValidWebSession(response.cookies, currentWebPassword().value));
  process.env.PI_WEB_PASSWORD = "from the environment";
  assert.equal((await (await put("a new password")).json()).reason, "environment");
  assert.equal((await (await DELETE()).json()).reason, "environment");
});

test("the password stays while something outside needs it", async () => {
  saveWebPassword("the stored one");
  process.env.PI_WEB_HOSTNAME = "0.0.0.0";
  assert.equal((await (await DELETE()).json()).reason, "network");
  process.env.PI_WEB_HOSTNAME = "127.0.0.1";
  writeFileSync(join(dir, "pi-web-phone-access.json"), '{"enabled": true}');
  assert.equal((await (await DELETE()).json()).reason, "phone-access");
  writeFileSync(join(dir, "pi-web-phone-access.json"), '{"enabled": false}');
  assert.equal((await DELETE()).status, 200);
  assert.equal(currentWebPassword(), null);
});
