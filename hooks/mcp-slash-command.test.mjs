import assert from "node:assert/strict";
import test from "node:test";
import { deferred, refusal, renderSession, settle } from "./__fixtures__/agent-session-harness.mjs";

// A bare /mcp opens Settings › MCP when pi's built-in MCP extension owns it, or
// when the session has no /mcp at all (ADR 0006, lib/mcp-command.ts). These tests
// render the session hook and answer its get_commands requests; the palette's
// list is the hook's loadSlashCommands.

const builtinMcp = { name: "mcp", source: "extension", sourceInfo: { path: "builtin:mcp", source: "builtin", scope: "temporary", origin: "top-level" } };
const otherMcp = { name: "mcp", source: "extension", sourceInfo: { path: "/home/me/.pi/agent/extensions/mcp-adapter.ts", source: "local", scope: "user", origin: "top-level" } };
const deploy = { name: "deploy", source: "extension", sourceInfo: { path: "/project/.pi/extensions/deploy.ts", source: "local", scope: "project", origin: "top-level" } };

/**
 * The session hook, its list already loaded with `commands` when given. `getCommands`
 * answers the get_commands requests after that (its `data`, a promise, or a refusal).
 */
async function setup(t, { commands, getCommands = () => ({ commands: [] }), openSettings = true } = {}) {
  const opened = [];
  const session = await renderSession(t, {
    props: openSettings ? { onOpenSettings: (section) => opened.push(section) } : {},
    server: { commands: { get_commands: () => getCommands() } },
  });
  const { hook, step } = session;
  if (commands) {
    session.server.commands.get_commands = () => ({ commands });
    await hook.result.loadSlashCommands();
    await step();
    session.server.commands.get_commands = () => getCommands();
  }
  // get_commands requests from here on.
  const mark = session.commands().length;
  const requests = () => session.commands().slice(mark).map((command) => command.type);
  const run = async (text) => {
    const result = await hook.result.handleBuiltinSlashCommand(text);
    await step();
    return result;
  };
  const load = () => hook.result.loadSlashCommands();
  return { ...session, opened, requests, run, load, list: () => hook.result.slashCommands };
}

test("a bare /mcp the built-in owns opens Settings › MCP with no notice and no request", async (t) => {
  const { run, opened, notices, requests } = await setup(t, { commands: [deploy, builtinMcp] });
  assert.deepEqual(await run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(opened, ["mcp"]);
  // complete() says nothing for a command that opens a panel.
  assert.deepEqual(notices(), []);
  assert.deepEqual(requests(), []);
});

test("another extension's /mcp is sent as before", async (t) => {
  const { run, opened, notices } = await setup(t, { commands: [deploy, otherMcp] });
  assert.deepEqual(await run("/mcp"), { handled: false });
  assert.deepEqual(opened, []);
  assert.deepEqual(notices(), []);
});

test("with several extensions' mcp:1 / mcp:2, a bare /mcp opens Settings and /mcp:1 is sent", async (t) => {
  // pi runs neither for a bare /mcp (it looks commands up by exact name), so sending it would
  // hand the model the text "/mcp"; Settings › MCP says which extensions took the name.
  const commands = [{ ...otherMcp, name: "mcp:1" }, { ...otherMcp, name: "mcp:2" }];
  const bare = await setup(t, { commands });
  assert.deepEqual(await bare.run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(bare.opened, ["mcp"]);
  await bare.teardown();
  const numbered = await setup(t, { commands });
  assert.deepEqual(await numbered.run("/mcp:1"), { handled: false });
  assert.deepEqual(numbered.opened, []);
});

test("every /mcp subcommand is sent, without asking whose /mcp it is", async (t) => {
  for (const message of ["/mcp login docs", "/mcp logout", "/mcp reconnect", "/mcp   login"]) {
    const { run, opened, requests, teardown } = await setup(t);
    assert.deepEqual(await run(message), { handled: false }, message);
    assert.deepEqual(opened, []);
    assert.deepEqual(requests(), []);
    await teardown();
  }
});

test("a command list still loading is awaited, not guessed", async (t) => {
  // The palette asks for the list as "/mcp" is typed; Enter often comes first.
  const load = deferred();
  const first = await setup(t, { getCommands: () => load.promise });
  void first.load();
  await first.step();
  let settled = false;
  const result = first.run("/mcp").then((value) => { settled = true; return value; });
  await settle();
  assert.equal(settled, false);
  assert.deepEqual(first.opened, []);
  load.resolve({ commands: [builtinMcp] });
  assert.deepEqual(await result, { handled: true, action: "openSettings" });
  assert.deepEqual(first.opened, ["mcp"]);
  assert.deepEqual(first.requests(), ["get_commands"], "the request under way is reused");
  await first.teardown();

  const other = deferred();
  const second = await setup(t, { getCommands: () => other.promise });
  void second.load();
  await second.step();
  const sent = second.run("/mcp");
  other.resolve({ commands: [otherMcp] });
  assert.deepEqual(await sent, { handled: false });
  await second.teardown();

  // A request under way wins over an older list, which a reload may have outdated.
  const fresh = deferred();
  const third = await setup(t, { commands: [otherMcp], getCommands: () => fresh.promise });
  void third.load();
  await third.step();
  const opened = third.run("/mcp");
  fresh.resolve({ commands: [builtinMcp] });
  assert.deepEqual(await opened, { handled: true, action: "openSettings" });
});

test("with no list yet, /mcp asks for one and keeps it", async (t) => {
  const { hook, run, requests, list, teardown } = await setup(t, { getCommands: () => ({ commands: [builtinMcp] }) });
  assert.deepEqual(await run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(requests(), ["get_commands"]);
  // The palette renders the list it kept.
  assert.deepEqual(list(), [builtinMcp]);
  assert.equal(hook.result.slashCommandsLoading, false);
  // The next bare /mcp reads the kept list without asking again.
  assert.deepEqual(await run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(requests(), ["get_commands"]);
  await teardown();

  // A Chat-only session (or MCP turned off) lists no /mcp at all.
  const chatOnly = await setup(t, { getCommands: () => ({ commands: [] }) });
  assert.deepEqual(await chatOnly.run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(chatOnly.requests(), ["get_commands"]);
});

test("a list that cannot be read sends /mcp as before", async (t) => {
  const errors = t.mock.method(console, "error", () => {});
  const failing = await setup(t, { getCommands: () => refusal("HTTP 500") });
  assert.deepEqual(await failing.run("/mcp"), { handled: false });
  assert.deepEqual(failing.opened, []);
  assert.deepEqual(failing.notices(), []);
  assert.equal(errors.mock.calls.filter((call) => call.arguments[0] === "Failed to load slash commands:").length, 1);
  // The failed request is let go of: the next bare /mcp asks again.
  failing.server.commands.get_commands = () => ({ commands: [builtinMcp] });
  assert.deepEqual(await failing.run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(failing.requests(), ["get_commands", "get_commands"]);
  await failing.teardown();

  // A failed refresh falls back to the list already loaded.
  const refresh = deferred();
  const known = await setup(t, { commands: [builtinMcp], getCommands: () => refresh.promise });
  void known.load();
  await known.step();
  const result = known.run("/mcp");
  refresh.resolve(refusal("HTTP 500"));
  assert.deepEqual(await result, { handled: true, action: "openSettings" });
});

test("a list cleared by set_tools is not written back by a request it outdated", async (t) => {
  // Another extension's /mcp, then a switch to Chat only while the palette's request runs.
  const answer = deferred();
  const { hook, server, step, run, requests, list, load } = await setup(t, { getCommands: () => answer.promise });
  server.commands.set_tools = () => ({ sessionId: "s1" });
  server.commands.get_state = () => ({});
  const outdated = load();
  await step();
  assert.deepEqual(requests(), ["get_commands"]);
  await hook.result.handleToolPresetChange("none");
  await step();
  answer.resolve({ commands: [otherMcp] });
  assert.deepEqual(await outdated, [otherMcp]);
  await step();
  assert.deepEqual(list(), [], "the cleared list stays cleared");
  assert.equal(hook.result.slashCommandsLoading, false, "nothing newer is loading, so the palette stops waiting");

  // The next bare /mcp asks the session as it is now: Chat only lists no /mcp.
  server.commands.get_commands = () => ({ commands: [] });
  assert.deepEqual(await run("/mcp"), { handled: true, action: "openSettings" });
  assert.deepEqual(requests().filter((type) => type === "get_commands"), ["get_commands", "get_commands"]);
});

test("an older request answering after a newer one does not overwrite it", async (t) => {
  const answers = [deferred(), deferred()];
  let next = 0;
  const { hook, step, load, list } = await setup(t, { getCommands: () => answers[next++].promise });
  const older = load();
  const newer = load();
  await step();
  answers[1].resolve({ commands: [builtinMcp] });
  await newer;
  await step();
  assert.deepEqual(list(), [builtinMcp]);
  const shown = list();
  answers[0].resolve({ commands: [otherMcp] });
  await older;
  await step();
  assert.equal(list(), shown, "the older answer writes nothing");
  assert.equal(hook.result.slashCommandsLoading, false);
});

test("without a way to open Settings, /mcp is sent", async (t) => {
  const { run, requests } = await setup(t, { commands: [builtinMcp], openSettings: false });
  assert.deepEqual(await run("/mcp"), { handled: false });
  assert.deepEqual(requests(), []);
});
