import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { __testing, parseSshCommand } = await jiti.import("./remote-connection.ts");
const { rememberCredentials, cachedPassword, credentialCache, CREDENTIAL_CACHE_MAX_ENTRIES } = __testing;

function target(index) {
  return {
    host: `host-${index}.example`,
    port: 22,
    username: "user",
    identityFiles: [],
    label: `user@host-${index}.example:22`,
    command: "ssh test",
  };
}

test("the credential cache evicts the oldest entry once it exceeds its capacity, instead of growing without bound", () => {
  for (let i = 0; i < CREDENTIAL_CACHE_MAX_ENTRIES + 10; i++) {
    rememberCredentials(target(i), `password-${i}`, undefined);
  }

  const cache = credentialCache();
  assert.ok(cache?.passwords);
  assert.equal(cache.passwords.size, CREDENTIAL_CACHE_MAX_ENTRIES, "cache size stays capped");

  // The oldest entries (0..9) were evicted; the most recent ones remain.
  assert.equal(cachedPassword(target(0)), undefined);
  assert.equal(cachedPassword(target(9)), undefined);
  assert.equal(cachedPassword(target(CREDENTIAL_CACHE_MAX_ENTRIES + 9)), `password-${CREDENTIAL_CACHE_MAX_ENTRIES + 9}`);
});

test("re-remembering an existing host's credential refreshes it without growing the cache", () => {
  const cache = credentialCache();
  const sizeBefore = cache.passwords.size;
  const t = target(CREDENTIAL_CACHE_MAX_ENTRIES + 9);
  rememberCredentials(t, "password-refreshed", undefined);
  assert.equal(cache.passwords.size, sizeBefore);
  assert.equal(cachedPassword(t), "password-refreshed");
});

test("keeps backslashes in Windows identity paths from the SSH command, quoted or not", () => {
  const unquoted = parseSshCommand("ssh -i C:\\Users\\me\\.ssh\\id_rsa user@host");
  assert.deepEqual(unquoted.identityFiles, ["C:\\Users\\me\\.ssh\\id_rsa"]);
  const quoted = parseSshCommand('ssh -i "C:\\Users\\me\\.ssh\\id_rsa" user@host');
  assert.deepEqual(quoted.identityFiles, ["C:\\Users\\me\\.ssh\\id_rsa"]);
});

test("still unescapes shell metacharacters and expands a ~\\ home prefix", () => {
  const escaped = parseSshCommand("ssh -i /path\\ with\\ space/key user@host");
  assert.deepEqual(escaped.identityFiles, ["/path with space/key"]);
  const home = parseSshCommand("ssh -i ~\\id_rsa user@host");
  assert.deepEqual(home.identityFiles, [path.join(os.homedir(), "id_rsa")]);
});
