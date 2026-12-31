import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-plugin-route-"));
const agentDir = join(root, "agent");
const cwd = join(root, "project");
const previousEnv = {
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};
process.env.PI_CODING_AGENT_DIR = agentDir;
// The SDK reads ~/.agents; keep the real home out of these writes.
process.env.HOME = join(root, "home");
process.env.USERPROFILE = join(root, "home");
await mkdir(join(agentDir, "extensions"), { recursive: true });
await mkdir(cwd);
await writeFile(join(agentDir, "extensions", "rtk.ts"), "export default () => {};\n");

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { allowFileRoot } = await jiti.import("../../../lib/file-access.ts");
const { trustProject } = await jiti.import("../../../lib/project-trust.ts");
const { GET, POST } = await jiti.import("./route.ts");
allowFileRoot(cwd);

after(async () => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

test("lists auto-discovered top-level extensions", async () => {
  const response = await GET(new Request(`http://localhost/api/plugins?cwd=${encodeURIComponent(cwd)}`));
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.packages, []);
  assert.deepEqual(body.standaloneExtensions, [{
    kind: "extension",
    name: "rtk",
    path: join(agentDir, "extensions", "rtk.ts"),
    relativePath: "extensions/rtk.ts",
    scope: "global",
    enabled: true,
  }]);
  assert.equal(body.totals.extensions, 1);
});

test("reports the package description from package.json", async () => {
  const packageDir = join(root, "pkg-with-description");
  await mkdir(join(packageDir, "extensions"), { recursive: true });
  await writeFile(join(packageDir, "package.json"), JSON.stringify({
    name: "pkg-with-description",
    version: "1.2.3",
    description: "Adds descriptions to the Plugins panel.",
  }));
  await writeFile(join(packageDir, "extensions", "index.ts"), "export default () => {};\n");
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [packageDir] }));

  const response = await GET(new Request(`http://localhost/api/plugins?cwd=${encodeURIComponent(cwd)}`));
  const body = await response.json();

  assert.equal(response.status, 200);
  const installed = body.packages.find((pkg) => pkg.source === packageDir);
  assert.ok(installed, "configured package is listed");
  assert.equal(installed.description, "Adds descriptions to the Plugins panel.");
});

async function makePackage(name) {
  const packageDir = join(root, name);
  await mkdir(join(packageDir, "extensions"), { recursive: true });
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
  await writeFile(join(packageDir, "extensions", "index.ts"), "export default () => {};\n");
  return packageDir;
}

const off = { extensions: [], skills: [], prompts: [], themes: [] };
const settingsPath = join(agentDir, "settings.json");

async function readPackages() {
  return JSON.parse(await readFile(settingsPath, "utf8")).packages;
}

function postPlugins(body, projectCwd = cwd) {
  return POST(new Request("http://localhost/api/plugins", {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json" },
    body: JSON.stringify({ cwd: projectCwd, ...body }),
  }));
}

test("bulk disable writes every listed package and reports each one", async () => {
  const [alpha, beta, gamma] = await Promise.all(["bulk-alpha", "bulk-beta", "bulk-gamma"].map(makePackage));
  await writeFile(settingsPath, JSON.stringify({
    packages: [alpha, { source: beta, ...off }, gamma],
  }));

  const response = await postPlugins({
    action: "disable",
    packages: [
      { source: alpha, scope: "global" },
      { source: beta, scope: "global" },
      { source: "npm:removed-since-load", scope: "global" },
    ],
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.results, [
    { source: alpha, scope: "global" },
    { source: beta, scope: "global" },
    { source: "npm:removed-since-load", scope: "global", error: "Package is not configured" },
  ]);
  // gamma was not listed, so the bulk write leaves it alone.
  assert.deepEqual(await readPackages(), [{ source: alpha, ...off }, { source: beta, ...off }, gamma]);
  const disabled = Object.fromEntries(body.packages.map((pkg) => [pkg.source, pkg.disabled]));
  assert.deepEqual(disabled, { [alpha]: true, [beta]: true, [gamma]: false });
});

test("bulk enable restores disabled packages and keeps a filtered one's filters", async () => {
  const [alpha, beta] = await Promise.all(["bulk-alpha", "bulk-beta"].map(makePackage));
  const filtered = { source: beta, extensions: ["extensions/index.ts"] };
  await writeFile(settingsPath, JSON.stringify({ packages: [{ source: alpha, ...off }, filtered] }));

  const response = await postPlugins({
    action: "enable",
    packages: [{ source: alpha, scope: "global" }, { source: beta, scope: "global" }],
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(body.results.map((result) => result.error), [undefined, undefined]);
  assert.deepEqual(await readPackages(), [alpha, filtered]);
});

test("bulk toggles refuse an untrusted project's packages without stopping global ones", async () => {
  const alpha = await makePackage("bulk-alpha");
  const untrusted = join(root, "untrusted-project");
  await mkdir(join(untrusted, ".pi"), { recursive: true });
  const projectSettings = JSON.stringify({ packages: ["npm:project-only"] });
  await writeFile(join(untrusted, ".pi", "settings.json"), projectSettings);
  allowFileRoot(untrusted);
  await writeFile(settingsPath, JSON.stringify({ packages: [alpha] }));

  const response = await postPlugins({
    action: "disable",
    packages: [{ source: alpha, scope: "global" }, { source: "npm:project-only", scope: "project" }],
  }, untrusted);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.results[0].error, undefined);
  assert.match(body.results[1].error, /must be trusted/);
  assert.deepEqual(await readPackages(), [{ source: alpha, ...off }]);
  assert.equal(await readFile(join(untrusted, ".pi", "settings.json"), "utf8"), projectSettings);
});

test("bulk toggles report a settings file the SDK could not load instead of success", async () => {
  const alpha = await makePackage("bulk-alpha");
  await writeFile(settingsPath, `{ "packages": ["${alpha}"]`);

  const response = await postPlugins({ action: "disable", packages: [{ source: alpha, scope: "global" }] });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.ok(body.results[0].error.startsWith(settingsPath), body.results[0].error);
  assert.equal(await readFile(settingsPath, "utf8"), `{ "packages": ["${alpha}"]`);
  await writeFile(settingsPath, JSON.stringify({ packages: [] }));
});

test("bulk toggles reject malformed package lists and other actions", async () => {
  const notAList = await postPlugins({ action: "disable", packages: "npm:x" });
  assert.equal(notAList.status, 400);
  const missingSource = await postPlugins({ action: "disable", packages: [{ scope: "global" }] });
  assert.equal(missingSource.status, 400);
  const remove = await postPlugins({ action: "remove", packages: [{ source: "npm:x", scope: "global" }] });
  assert.equal(remove.status, 400);
});

test("bulk disable leaves a filtered package alone and says why", async () => {
  const [alpha, beta] = await Promise.all(["bulk-alpha", "bulk-beta"].map(makePackage));
  const filtered = { source: beta, extensions: ["extensions/index.ts"] };
  await writeFile(settingsPath, JSON.stringify({ packages: [alpha, filtered] }));

  const response = await postPlugins({
    action: "disable",
    packages: [{ source: alpha, scope: "global" }, { source: beta, scope: "global" }],
  });
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.results[0].error, undefined);
  assert.match(body.results[1].error, /resource filters/);
  // Disabling would have emptied its lists, and enabling cannot restore them.
  assert.deepEqual(await readPackages(), [{ source: alpha, ...off }, filtered]);
});

test("enabling keeps an entry's own settings such as autoload", async () => {
  const [alpha, beta] = await Promise.all(["bulk-alpha", "bulk-beta"].map(makePackage));
  await writeFile(settingsPath, JSON.stringify({
    packages: [{ source: alpha, autoload: false, ...off }, { source: beta, autoload: false, ...off }],
  }));

  const single = await postPlugins({ action: "enable", source: alpha, scope: "global" });
  assert.equal(single.status, 200);
  const bulk = await postPlugins({ action: "enable", packages: [{ source: beta, scope: "global" }] });
  assert.equal(bulk.status, 200);

  assert.deepEqual(await readPackages(), [{ source: alpha, autoload: false }, { source: beta, autoload: false }]);
});

test("single toggles report a settings file the SDK could not load instead of success", async () => {
  const alpha = await makePackage("single-corrupt");
  const broken = `{ "packages": ["${alpha}"]`;
  await writeFile(settingsPath, broken);

  for (const action of ["disable", "enable"]) {
    const response = await postPlugins({ action, source: alpha, scope: "global" });
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.ok(body.error.startsWith(settingsPath), body.error);
    assert.equal(await readFile(settingsPath, "utf8"), broken);
  }
  await writeFile(settingsPath, JSON.stringify({ packages: [] }));
});

test("single toggles report a package the scope does not configure", async () => {
  const alpha = await makePackage("single-present");
  await writeFile(settingsPath, JSON.stringify({ packages: [alpha] }));

  for (const action of ["disable", "enable"]) {
    const response = await postPlugins({ action, source: "npm:removed-since-load", scope: "global" });
    const body = await response.json();

    assert.equal(response.status, 404);
    assert.match(body.error, /No matching package found/);
  }
  assert.deepEqual(await readPackages(), [alpha]);
});

test("single toggles match a package entry with surrounding whitespace", async () => {
  const alpha = await makePackage("single-padded");
  const padded = `  ${alpha}  `;
  await writeFile(settingsPath, JSON.stringify({ packages: [padded] }));

  const disabled = await postPlugins({ action: "disable", source: padded, scope: "global" });
  const disabledBody = await disabled.json();
  assert.equal(disabled.status, 200, disabledBody.error);
  assert.deepEqual(await readPackages(), [{ source: padded, ...off }]);
  assert.equal(disabledBody.packages.find((pkg) => pkg.source === padded)?.disabled, true);

  const enabled = await postPlugins({ action: "enable", source: alpha, scope: "global" });
  const enabledBody = await enabled.json();
  assert.equal(enabled.status, 200, enabledBody.error);
  assert.deepEqual(await readPackages(), [padded]);
  assert.equal(enabledBody.packages.find((pkg) => pkg.source === padded)?.disabled, false);
});

test("removes a local package stored relative to the agent dir", async () => {
  const packageDir = await makePackage("local-relative");
  const other = await makePackage("local-kept");
  // settings.json keeps a local path relative to its own folder, as pi
  // writes one, and this cwd resolves it somewhere else.
  const stored = relative(agentDir, packageDir);
  await writeFile(settingsPath, JSON.stringify({ packages: [other, stored] }));
  const nested = join(root, "workspace", "nested-project");
  await mkdir(nested, { recursive: true });
  allowFileRoot(nested);

  const response = await postPlugins({ action: "remove", source: stored, scope: "global" }, nested);
  const body = await response.json();

  assert.equal(response.status, 200, body.error);
  assert.deepEqual(await readPackages(), [other]);
  assert.equal(body.packages.some((pkg) => pkg.source === stored), false);
});

test("remove reports a package the scope does not configure", async () => {
  const other = await makePackage("local-kept");
  await writeFile(settingsPath, JSON.stringify({ packages: [other] }));

  const response = await postPlugins({ action: "remove", source: "../gone", scope: "global" });

  assert.equal(response.status, 404);
  assert.deepEqual(await readPackages(), [other]);
});

test("updating a local package stored relative to the agent dir succeeds", async () => {
  const packageDir = await makePackage("local-update");
  const stored = relative(agentDir, packageDir);
  await writeFile(settingsPath, JSON.stringify({ packages: [stored] }));
  const nested = join(root, "workspace", "nested-project");
  await mkdir(nested, { recursive: true });
  allowFileRoot(nested);

  const response = await postPlugins({ action: "update", source: stored, scope: "global" }, nested);
  const body = await response.json();

  assert.equal(response.status, 200, body.error);
  assert.deepEqual(await readPackages(), [stored]);
});

function listedExtension(body, path) {
  return body.standaloneExtensions.find((extension) => extension.path === path);
}

test("switches a global standalone extension as pi config does", async () => {
  const path = join(agentDir, "extensions", "rtk.ts");
  await writeFile(settingsPath, JSON.stringify({
    packages: [],
    extensions: ["!extensions/rtk.ts", "+extensions/rtk.ts", "-extensions/other.ts"],
  }));

  const disabled = await postPlugins({ action: "disable-extension", path, scope: "global" });
  const disabledBody = await disabled.json();
  assert.equal(disabled.status, 200, disabledBody.error);
  // Every override of the same pattern goes; the others stay in place.
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
    packages: [],
    extensions: ["-extensions/other.ts", `-${join("extensions", "rtk.ts")}`],
  });
  assert.equal(listedExtension(disabledBody, path).enabled, false);

  const enabled = await postPlugins({ action: "enable-extension", path, scope: "global" });
  const enabledBody = await enabled.json();
  assert.equal(enabled.status, 200, enabledBody.error);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
    packages: [],
    extensions: ["-extensions/other.ts", `+${join("extensions", "rtk.ts")}`],
  });
  assert.equal(listedExtension(enabledBody, path).enabled, true);
});

test("switches an extension back on however its entry spells the path", async () => {
  const path = join(agentDir, "extensions", "rtk.ts");
  for (const entry of ["-extensions/rtk.ts", `-${join("extensions", "rtk.ts")}`]) {
    await writeFile(settingsPath, JSON.stringify({ packages: [], extensions: [entry] }));

    const response = await postPlugins({ action: "enable-extension", path, scope: "global" });
    const body = await response.json();

    assert.equal(response.status, 200, body.error);
    assert.equal(listedExtension(body, path).enabled, true, entry);
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")).extensions, [`+${join("extensions", "rtk.ts")}`]);
  }
});

test("switches a project standalone extension in the project's settings", async () => {
  const project = join(root, "trusted-extension-project");
  await mkdir(join(project, ".pi", "extensions"), { recursive: true });
  await writeFile(join(project, ".pi", "extensions", "local.ts"), "export default () => {};\n");
  allowFileRoot(project);
  trustProject(project, agentDir);
  await writeFile(settingsPath, JSON.stringify({ packages: [] }));
  const path = join(project, ".pi", "extensions", "local.ts");

  const response = await postPlugins({ action: "disable-extension", path, scope: "project" }, project);
  const body = await response.json();

  assert.equal(response.status, 200, body.error);
  assert.deepEqual(JSON.parse(await readFile(join(project, ".pi", "settings.json"), "utf8")), {
    extensions: [`-${join("extensions", "local.ts")}`],
  });
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { packages: [] });
  assert.equal(listedExtension(body, path).enabled, false);
  assert.equal(listedExtension(body, path).scope, "project");
});

test("refuses a project extension switch in an untrusted folder", async () => {
  const project = join(root, "untrusted-extension-project");
  await mkdir(join(project, ".pi", "extensions"), { recursive: true });
  await writeFile(join(project, ".pi", "extensions", "local.ts"), "export default () => {};\n");
  allowFileRoot(project);

  const response = await postPlugins({
    action: "disable-extension",
    path: join(project, ".pi", "extensions", "local.ts"),
    scope: "project",
  }, project);

  assert.equal(response.status, 403);
  assert.equal(existsSync(join(project, ".pi", "settings.json")), false);
});

test("refuses to switch an extension the scope does not list", async () => {
  const settings = JSON.stringify({ packages: [], extensions: ["-extensions/other.ts"] });
  await writeFile(settingsPath, settings);

  const unknown = await postPlugins({
    action: "disable-extension",
    path: join(agentDir, "extensions", "missing.ts"),
    scope: "global",
  });
  assert.equal(unknown.status, 404);
  // A global extension named under the project scope is not that scope's.
  const wrongScope = await postPlugins({
    action: "disable-extension",
    path: join(agentDir, "extensions", "rtk.ts"),
    scope: "project",
  });
  assert.equal(wrongScope.status, 404);
  const noPath = await postPlugins({ action: "enable-extension", scope: "global" });
  assert.equal(noPath.status, 400);

  assert.equal(await readFile(settingsPath, "utf8"), settings);
  assert.equal(existsSync(join(cwd, ".pi", "settings.json")), false);
});

test("switching a settings-listed extension keeps the entry that lists it", async () => {
  const outside = join(root, "listed-outside");
  await mkdir(outside, { recursive: true });
  const path = join(outside, "listed.ts");
  await writeFile(path, "export default () => {};\n");
  const entry = relative(agentDir, path);
  await writeFile(settingsPath, JSON.stringify({ packages: [], extensions: [entry] }));

  const disabled = await postPlugins({ action: "disable-extension", path, scope: "global" });
  const disabledBody = await disabled.json();
  assert.equal(disabled.status, 200, disabledBody.error);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")).extensions, [entry, `-${entry}`]);
  assert.equal(listedExtension(disabledBody, path)?.enabled, false);

  const enabled = await postPlugins({ action: "enable-extension", path, scope: "global" });
  const enabledBody = await enabled.json();
  assert.equal(enabled.status, 200, enabledBody.error);
  assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")).extensions, [entry, `+${entry}`]);
  assert.equal(listedExtension(enabledBody, path)?.enabled, true);
});
