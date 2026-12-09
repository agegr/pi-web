import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { POST } = await jiti.import("./route.ts");
const { projectIdentityKey } = await jiti.import("../../../../lib/project-identity.ts");

test("validated cwd responses include server-resolved project identity", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "pi-web-cwd-validate-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const response = await POST(new Request("http://localhost/api/cwd/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd }),
  }));

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    cwd,
    projectRoot: cwd,
    projectKey: projectIdentityKey(cwd),
  });
});

async function validate(cwd) {
  const response = await POST(new Request("http://localhost/api/cwd/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd }),
  }));
  return { status: response.status, body: await response.json() };
}

test("only a folder that is not there gets the typed missing answer (#1879)", async (t) => {
  const base = await mkdtemp(path.join(os.tmpdir(), "pi-web-cwd-validate-"));
  t.after(async () => {
    await chmod(path.join(base, "locked"), 0o755).catch(() => {});
    await rm(base, { recursive: true, force: true });
  });
  const gone = path.join(base, "gone");
  assert.deepEqual(await validate(gone), {
    status: 400,
    body: { error: `Directory does not exist: ${gone}`, reason: "cwd-missing", cwd: gone },
  });

  // A folder the server cannot look into is not "gone": the page keeps it.
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const locked = path.join(base, "locked");
  await mkdir(path.join(locked, "inside"), { recursive: true });
  await chmod(locked, 0o000);
  const { status, body } = await validate(path.join(locked, "inside"));
  assert.equal(status, 400);
  assert.equal(body.reason, undefined);
  assert.match(body.error, /EACCES/);
});

test("on Windows, a ~\\ path is the folder under home, not under the server's cwd", { skip: process.platform !== "win32" }, async (t) => {
  const inside = await mkdtemp(path.join(os.homedir(), ".pi-web-cwd-validate-"));
  t.after(() => rm(inside, { recursive: true, force: true }));

  const { status, body } = await validate(`~\\${path.basename(inside)}`);
  assert.equal(status, 200);
  assert.equal(body.cwd, inside);
});
