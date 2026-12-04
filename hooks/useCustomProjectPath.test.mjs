import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// The hook runs against the React stand-in and a scripted fetch: each request
// takes the next answer in line.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useCustomProjectPath } = await jiti.import("./useCustomProjectPath.ts");

const answers = [];
const requests = [];
globalThis.fetch = async (url, init = {}) => {
  requests.push({ url, method: init.method ?? "GET", body: init.body === undefined ? undefined : JSON.parse(init.body) });
  const answer = answers.shift();
  if (!answer) throw new Error(`no answer scripted for ${url}`);
  return answer();
};

const json = (status, body) => () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const validated = (cwd, projectRoot = cwd, projectKey = projectRoot) => json(200, { cwd, projectRoot, projectKey });
const offline = () => () => Promise.reject(new TypeError("fetch failed"));

// This browser's storage: the picker starts at the folder validated last.
const storage = new Map();
const LAST_CUSTOM_CWD = "pi-web:last-custom-cwd";
globalThis.window = {
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
};

/** Lets the scripted fetches and their JSON bodies resolve, then renders what they set. */
async function settle(hook) {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
  hook.flush();
}

const mounted = [];
test.afterEach(() => {
  for (const hook of mounted.splice(0)) hook.unmount();
  assert.equal(answers.length, 0, "every scripted answer was used");
  requests.length = 0;
  storage.clear();
});

/** The hook with what it reports recorded: the cwds it selects, the focus it settles. */
function render() {
  const selected = [];
  const focused = [];
  const hook = renderHook(useCustomProjectPath, {
    onSelectCwd: (cwd) => selected.push(cwd),
    focusAfterCommit: (target) => focused.push(target()),
  });
  mounted.push(hook);
  return { hook, selected, focused };
}

const element = (name, connected = true) => ({ name, isConnected: connected });

test("a folder picked for the files tab is validated, remembered and becomes the sidebar's cwd with its project", async () => {
  storage.set(LAST_CUSTOM_CWD, "/work/earlier");
  const { hook, selected, focused } = render();
  assert.equal(hook.result.value, "/work/earlier", "the picker starts at the folder validated last");
  assert.equal(hook.result.open, false);

  hook.result.openForFiles();
  hook.flush();
  assert.equal(hook.result.open, "files");

  answers.push(validated("/work/alpha/sub", "/work/alpha", "key:alpha"));
  const commit = hook.result.commit("  /work/alpha/sub/  ");
  hook.flush();
  assert.equal(hook.result.validating, true);
  await commit;
  await settle(hook);
  assert.deepEqual(requests, [{ url: "/api/cwd/validate", method: "POST", body: { cwd: "/work/alpha/sub/" } }]);
  assert.equal(hook.result.validating, false);
  assert.equal(hook.result.open, false);
  assert.equal(hook.result.error, null);
  assert.deepEqual(hook.result.validatedProject, { cwd: "/work/alpha/sub", root: "/work/alpha", key: "key:alpha" });
  assert.deepEqual(selected, ["/work/alpha/sub"]);
  assert.deepEqual(focused, [], "the files tab's focus is the picker's own business");
  // The server's path is what the picker shows next time, in this browser too.
  assert.equal(hook.result.value, "/work/alpha/sub");
  assert.equal(storage.get(LAST_CUSTOM_CWD), "/work/alpha/sub");
});

test("a refused folder keeps the picker open with the server's reason; a failed request says why", async () => {
  const { hook, selected } = render();
  hook.result.openForFiles();
  hook.flush();

  answers.push(json(404, { error: "No such folder" }));
  await hook.result.commit("/gone");
  await settle(hook);
  assert.equal(hook.result.open, "files");
  assert.equal(hook.result.error, "No such folder");
  assert.equal(hook.result.validating, false);

  // An answer without the project identity is no answer.
  answers.push(json(500, {}));
  await hook.result.commit("/broken");
  await settle(hook);
  assert.equal(hook.result.error, "HTTP 500");

  answers.push(offline());
  await hook.result.commit("/offline");
  await settle(hook);
  assert.equal(hook.result.error, "fetch failed");

  // Opening it again clears the old reason.
  hook.result.openForFiles();
  hook.flush();
  assert.equal(hook.result.error, null);
  assert.deepEqual(selected, []);
  assert.equal(hook.result.validatedProject, null);
  assert.equal(storage.has(LAST_CUSTOM_CWD), false);

  // Nothing typed: nothing asked.
  await hook.result.commit("   ");
  assert.equal(requests.length, 3);
});

test("the composer's bar gets its folder: the sidebar's cwd and identity stay, its control takes focus back", async () => {
  const { hook, selected, focused } = render();
  const picks = [];
  const opener = element("project button");
  hook.result.openForNewSession((target) => picks.push(target), opener);
  hook.flush();
  assert.equal(hook.result.open, "new-session");

  answers.push(validated("/work/beta", "/work/beta", "key:beta"));
  await hook.result.commit("/work/beta");
  await settle(hook);
  assert.deepEqual(picks, [{ cwd: "/work/beta", projectKey: "key:beta", projectRoot: "/work/beta" }]);
  assert.deepEqual(selected, [], "the shell moves the cwd, only if the composer moves");
  assert.equal(hook.result.validatedProject, null);
  assert.equal(hook.result.open, false);
  // Not moved (the folder in use): the bar's button gets the focus back.
  assert.deepEqual(focused, [opener]);

  // The callback is used once: a later pick for the files tab is the files tab's.
  hook.result.openForFiles();
  hook.flush();
  answers.push(validated("/work/gamma"));
  await hook.result.commit("/work/gamma");
  await settle(hook);
  assert.equal(picks.length, 1);
  assert.deepEqual(selected, ["/work/gamma"]);
});

test("Cancel forgets the bar's callback and gives its control the focus back, if it is still there", async () => {
  const { hook, focused } = render();
  const picks = [];
  const opener = element("project button");
  hook.result.openForNewSession((target) => picks.push(target), opener);
  hook.flush();
  hook.result.cancel();
  hook.flush();
  assert.equal(hook.result.open, false);
  assert.deepEqual(focused, [opener]);

  // Gone with a remount meanwhile: nothing to focus.
  hook.result.openForNewSession((target) => picks.push(target), element("old button", false));
  hook.flush();
  hook.result.cancel();
  hook.flush();
  assert.deepEqual(focused, [opener, null]);

  // The files tab's Cancel moves no focus.
  hook.result.openForFiles();
  hook.flush();
  hook.result.cancel();
  hook.flush();
  assert.equal(focused.length, 2);

  // The forgotten callback never hears of a later pick.
  hook.result.openForFiles();
  hook.flush();
  answers.push(validated("/work/alpha"));
  await hook.result.commit("/work/alpha");
  await settle(hook);
  assert.deepEqual(picks, []);
});

test("\"Use default directory\" validates today's folder without remembering it, for the files tab or the bar", async () => {
  storage.set(LAST_CUSTOM_CWD, "/work/typed");
  const { hook, selected, focused } = render();

  answers.push(json(200, { cwd: "/home/u/pi-cwd/20261204" }), validated("/home/u/pi-cwd/20261204"));
  await hook.result.openDefaultDirectory();
  await settle(hook);
  assert.deepEqual(requests.map(({ url, method }) => `${method} ${url}`), ["POST /api/default-cwd", "POST /api/cwd/validate"]);
  assert.deepEqual(selected, ["/home/u/pi-cwd/20261204"]);
  assert.equal(hook.result.value, "/work/typed", "not a path the user typed");
  assert.equal(storage.get(LAST_CUSTOM_CWD), "/work/typed");

  // The bar's: the folder goes to its callback, with no control to focus.
  const picks = [];
  answers.push(json(200, { cwd: "/home/u/pi-cwd/20261204" }), validated("/home/u/pi-cwd/20261204"));
  hook.result.openDefaultDirectoryForNewSession((target) => picks.push(target));
  await settle(hook);
  assert.deepEqual(picks, [{ cwd: "/home/u/pi-cwd/20261204", projectKey: "/home/u/pi-cwd/20261204", projectRoot: "/home/u/pi-cwd/20261204" }]);
  assert.equal(selected.length, 1);
  assert.deepEqual(focused, [null]);

  // A failure says nothing.
  answers.push(offline());
  await hook.result.openDefaultDirectory();
  await settle(hook);
  assert.equal(hook.result.error, null);
});

test("a pick that names its project is remembered as the cwd's identity; one without it changes nothing", () => {
  const { hook } = render();
  hook.result.rememberProject({ cwd: "/work/alpha-wt", projectKey: "key:alpha", projectRoot: "/work/alpha" });
  hook.flush();
  assert.deepEqual(hook.result.validatedProject, { cwd: "/work/alpha-wt", root: "/work/alpha", key: "key:alpha" });
  hook.result.rememberProject({ cwd: "/work/other" });
  hook.result.rememberProject({ cwd: "/work/other", projectKey: "key:other", projectRoot: null });
  hook.flush();
  assert.deepEqual(hook.result.validatedProject, { cwd: "/work/alpha-wt", root: "/work/alpha", key: "key:alpha" });
});
