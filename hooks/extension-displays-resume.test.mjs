import assert from "node:assert/strict";
import test from "node:test";
import { deferred, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// Opening the event stream is what starts an idle-reaped or evicted runtime again, so the
// page's `/api/sessions/[id]/state` read often runs before the wrapper is registered and
// gets `{ running: false }`. Neither remembered statuses (#2423, #2444) nor statuses and
// widgets set before the stream subscribed arrive as SSE events, so the `connected` status
// read (`GET /api/agent/[id]?systemPrompt=0`) must apply them without overwriting the
// stream's footer/header or live updates that arrived meanwhile.

test("opening an idle-reaped session restores extension statuses and widgets from the connected read", async (t) => {
  const reads = [];
  const env = await renderSession(t, {
    connect: false,
    server: {
      state: () => ({ running: false }),
      status: (_sid, url) => {
        const read = deferred();
        reads.push({ url, ...read });
        return read.promise;
      },
    },
  });

  assert.deepEqual(env.hook.result.extensionStatuses, []);
  assert.deepEqual(env.hook.result.extensionWidgets, []);

  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  assert.equal(reads.length, 1);
  assert.equal(reads[0].url, "/api/agent/s1?systemPrompt=0");

  const statuses = [{ key: "quota", text: "80% left" }];
  const widgets = [{ key: "tasks", lines: ["1 open"], placement: "aboveEditor" }];
  reads[0].resolve({
    running: true,
    state: {
      extensionStatuses: statuses,
      extensionWidgets: widgets,
    },
  });
  await env.step();

  assert.deepEqual(env.hook.result.extensionStatuses, statuses);
  assert.deepEqual(env.hook.result.extensionWidgets, widgets);

  // A reply after the runtime has already gone again knows no displays and leaves them as shown.
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  reads[1].resolve({ running: false });
  await env.step();
  assert.deepEqual(env.hook.result.extensionStatuses, statuses);
  assert.deepEqual(env.hook.result.extensionWidgets, widgets);
});

test("a rebuilt or reconnected runtime replaces or clears stale statuses and widgets when /state answered idle", async (t) => {
  const env = await renderSession(t, {
    server: {
      state: () => ({
        running: true,
        state: {
          extensionStatuses: [
            { key: "quota", text: "80% left" },
            { key: "temp", text: "armed" },
          ],
          extensionWidgets: [{ key: "tasks", lines: ["1 open"], placement: "aboveEditor" }],
        },
      }),
    },
  });

  assert.deepEqual(env.hook.result.extensionStatuses, [
    { key: "quota", text: "80% left" },
    { key: "temp", text: "armed" },
  ]);
  assert.equal(env.hook.result.extensionWidgets.length, 1);

  // Disk-ahead eviction (`wrapperRebuilt`) on reconnect: `/state` runs while the old wrapper
  // closes and the new one is not registered yet (`running: false`), then the new stream
  // connects with `session_start` having updated `quota` and cleared `temp`.
  env.server.read = (sid) => sessionRead(sid, { wrapperRebuilt: true });
  env.server.state = () => ({ running: false });
  env.server.status = () => ({
    running: true,
    state: {
      extensionStatuses: [{ key: "quota", text: "refreshed" }],
      extensionWidgets: [],
    },
  });
  env.open()[0].onerror({});
  await env.tick(1_000);
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });
  // `wrapperRebuilt` opened a fresh stream for the replacement runtime: connect it.
  env.server.read = (sid) => sessionRead(sid);
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });

  assert.deepEqual(env.hook.result.extensionStatuses, [{ key: "quota", text: "refreshed" }]);
  assert.deepEqual(env.hook.result.extensionWidgets, []);

  // Reconnecting after the extension was removed or reloaded elsewhere clears what was shown.
  env.server.status = () => ({
    running: true,
    state: { extensionStatuses: [], extensionWidgets: [] },
  });
  env.open()[0].onerror({});
  await env.tick(1_000);
  await env.emit({ type: "connected", sessionId: "s1", isStreaming: false });

  assert.deepEqual(env.hook.result.extensionStatuses, []);
});

test("the connected status read does not clobber the stream's resized custom footer or header", async (t) => {
  const statusRead = deferred();
  const env = await renderSession(t, {
    connect: false,
    server: {
      state: () => ({ running: false }),
      status: () => statusRead.promise,
    },
  });

  await env.hook.result.resizeExtensionFooter(44);
  await env.step();

  await env.emit(
    { type: "connected", sessionId: "s1", isStreaming: false },
    { type: "extension_footer", lines: ["92-col footer"] },
    { type: "extension_header", lines: ["live header"] },
    { type: "extension_footer", lines: ["44-col footer"] },
  );

  statusRead.resolve({
    running: true,
    state: {
      extensionStatuses: [{ key: "quota", text: "80% left" }],
      extensionFooter: ["92-col stale footer"],
      extensionHeader: null,
    },
  });
  await env.step();

  assert.deepEqual(env.hook.result.extensionStatuses, [{ key: "quota", text: "80% left" }]);
  assert.deepEqual(env.hook.result.extensionFooter, ["44-col footer"]);
  assert.deepEqual(env.hook.result.extensionHeader, ["live header"]);
});

test("live setStatus and setWidget events during an in-flight connected read are preserved", async (t) => {
  const statusRead = deferred();
  const env = await renderSession(t, {
    connect: false,
    server: {
      state: () => ({ running: false }),
      status: () => statusRead.promise,
    },
  });

  await env.emit(
    { type: "connected", sessionId: "s1", isStreaming: false },
    { type: "extension_ui_request", id: "u1", method: "setStatus", statusKey: "live", statusText: "fresh" },
    { type: "extension_ui_request", id: "u2", method: "setStatus", statusKey: "cleared", statusText: undefined },
    {
      type: "extension_ui_request",
      id: "u3",
      method: "setWidget",
      widgetKey: "w1",
      widgetLines: ["fresh widget"],
      widgetPlacement: "aboveEditor",
    },
  );

  // The HTTP status read was snapshotted on the server before those live events ran.
  statusRead.resolve({
    running: true,
    state: {
      extensionStatuses: [
        { key: "remembered", text: "80% left" },
        { key: "cleared", text: "stale" },
        { key: "live", text: "older" },
      ],
      extensionWidgets: [
        { key: "w1", lines: ["older widget"], placement: "aboveEditor" },
        { key: "w2", lines: ["kept widget"], placement: "belowEditor" },
      ],
    },
  });
  await env.step();

  assert.deepEqual(env.hook.result.extensionStatuses, [
    { key: "remembered", text: "80% left" },
    { key: "live", text: "fresh" },
  ]);
  assert.deepEqual(env.hook.result.extensionWidgets, [
    { key: "w1", lines: ["fresh widget"], placement: "aboveEditor" },
    { key: "w2", lines: ["kept widget"], placement: "belowEditor" },
  ]);
});

test("a late connected read does not restore displays cleared by set_tools or /reload", async (t) => {
  for (const reset of [
    async (env) => {
      env.server.commands.set_tools = () => ({ sessionId: "s1", recreated: false });
      env.server.commands.get_state = () => ({ extensionStatuses: [], extensionWidgets: [] });
      await env.hook.result.handleToolPresetChange("none");
      await env.step();
    },
    async (env) => {
      env.server.state = () => ({ running: true, state: { extensionStatuses: [], extensionWidgets: [] } });
      await env.hook.result.handleBuiltinSlashCommand("/reload");
      await env.step();
    },
  ]) {
    const statusRead = deferred();
    const env = await renderSession(t, {
      connect: false,
      server: {
        state: () => ({ running: false }),
        status: () => statusRead.promise,
      },
    });

    await env.emit(
      { type: "connected", sessionId: "s1", isStreaming: false },
      { type: "extension_ui_request", id: "u1", method: "setStatus", statusKey: "quota", statusText: "before reset" },
    );
    assert.deepEqual(env.hook.result.extensionStatuses, [{ key: "quota", text: "before reset" }]);
    await reset(env);
    assert.deepEqual(env.hook.result.extensionStatuses, []);

    statusRead.resolve({
      running: true,
      state: {
        extensionStatuses: [{ key: "quota", text: "stale" }],
        extensionWidgets: [{ key: "w1", lines: ["stale"], placement: "aboveEditor" }],
      },
    });
    await env.step();

    assert.deepEqual(env.hook.result.extensionStatuses, []);
    assert.deepEqual(env.hook.result.extensionWidgets, []);
    await env.teardown();
  }
});
