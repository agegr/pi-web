import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import test from "node:test";

/** What the trial says as it refuses to start. Its driver is missing, so it gets no further than that. */
function refusal(env) {
  const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "../try.mjs")], {
    encoding: "utf8",
    env: { ...process.env, NO_OPEN: "1", PI_WEB_PASSWORD: "", PI_REMOTE_DESKTOP_HOST: "", PI_REMOTE_DESKTOP_DRIVER: "/no driver", ...env },
  });
  assert.equal(status, 1);
  return stderr;
}

test("the trial listens beyond this computer only with a password", () => {
  for (const host of ["0.0.0.0", "::", "192.0.2.1"]) {
    assert.match(refusal({ PI_REMOTE_DESKTOP_HOST: host }), /Set PI_WEB_PASSWORD/);
    assert.match(refusal({ PI_REMOTE_DESKTOP_HOST: host, PI_WEB_PASSWORD: "x" }), /no driver is missing/);
  }
  for (const host of ["", "127.0.0.1", "localhost"]) assert.match(refusal({ PI_REMOTE_DESKTOP_HOST: host }), /no driver is missing/);
});
