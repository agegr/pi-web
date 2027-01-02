import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const { isPhoneAccessEnabled, loadNetwork, phoneNetworkFile } = await createJiti(import.meta.url).import("../lib/phone-access/network.ts");

const script = fileURLToPath(new URL("./move-old-settings.cjs", import.meta.url));
const cli = fileURLToPath(new URL("../bin/pi-web.js", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "move-old-settings-"));
after(() => rmSync(root, { recursive: true, force: true }));

let old, agent;
beforeEach(() => {
  const dir = mkdtempSync(join(root, "user-"));
  old = join(dir, "phone-access.json");
  agent = join(dir, ".pi", "agent");
  process.env.PI_CODING_AGENT_DIR = agent;
});
const move = (password, phone) => {
  const { status, stderr } = spawnSync(process.execPath, [script, cli, old, phone], { input: password, encoding: "utf8" });
  return stderr ? `${status} ${stderr}` : status;
};
const stored = () => readFileSync(join(agent, "pi-web-password"), "utf8");

// As the apps up to 0.27 wrote it.
const network = { id: "0123456789ab", networkName: "pi-web-abcdefgh", networkSecret: "abcdefghijkmnpqrstuv", nodes: null, gatePort: 23456, gateKey: "-----BEGIN PRIVATE KEY-----\nMIG/AgEA\n-----END PRIVATE KEY-----\n" };

test("phones keep their network, key and password, and the old files stay", () => {
  const text = JSON.stringify(network);
  writeFileSync(old, text);
  assert.equal(move("  das alte Passwört ", "on"), 0);
  assert.equal(stored(), "  das alte Passwört ");
  const moved = loadNetwork(phoneNetworkFile());
  for (const name of Object.keys(network)) assert.deepEqual(moved[name], network[name], name);
  assert.equal(moved.enabled, true);
  if (process.platform !== "win32") assert.equal(statSync(phoneNetworkFile()).mode & 0o777, 0o600);
  assert.equal(readFileSync(old, "utf8"), text);
});

test("the key moves with the switch off too, and the password stays in force", () => {
  writeFileSync(old, JSON.stringify(network));
  assert.equal(move("the-old-password", "off"), 0);
  assert.equal(stored(), "the-old-password");
  assert.equal(isPhoneAccessEnabled(), false);
  assert.equal(loadNetwork(phoneNetworkFile()).networkSecret, network.networkSecret);
});

test("what Pi Web has already wins", () => {
  writeFileSync(old, JSON.stringify(network));
  assert.equal(move("set-in-settings", "off"), 0);
  const before = readFileSync(phoneNetworkFile(), "utf8");
  writeFileSync(old, JSON.stringify({ ...network, networkSecret: "another" }));
  assert.equal(move("the-old-password", "on"), 0);
  assert.equal(stored(), "set-in-settings");
  assert.equal(readFileSync(phoneNetworkFile(), "utf8"), before);
});

test("someone who had neither gets no files, and a switch without a password stays off", () => {
  assert.equal(move("", "off"), 0);
  assert.equal(move("", "on"), 0);
  assert.ok(!existsSync(agent));
});

test("a switch that was on before there was a key, or next to a damaged one", () => {
  writeFileSync(old, "{");
  assert.equal(move("the-old-password", "on"), 0);
  assert.equal(isPhoneAccessEnabled(), true);
});

test("a key file that cannot be read is tried again", () => {
  assert.equal(spawnSync(process.execPath, [script, cli, root, "on"], { input: "the-old-password" }).status, 1);
  assert.ok(!existsSync(phoneNetworkFile()));
});
