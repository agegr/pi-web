// Renders the real useAgentSession on the hook shim (react-hook-shim.mjs) against
// a scripted server: a stub `fetch` that answers the routes the hook calls, and a
// stub `EventSource` whose instances the test drives with `emit(event)`. Mocked
// setTimeout / setInterval keep the hook's polls still until a test ticks them.
// Everything is undone in `t.after` (or by `teardown()`): the hook unmounts, its
// streams close, the timers, globals and the session view cache it wrote go back.
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

const shimPath = fileURLToPath(new URL("./react-hook-shim.mjs", import.meta.url));
/** One jiti for the hook and anything a test reads beside it (draft store, view cache): same module instances. */
export const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
export const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useAgentSession } = await jiti.import("../useAgentSession.ts");
const { deleteSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

export const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** A command refused the way /api/agent/[id] refuses one: `{ error }` with a non-2xx status. */
export const refusal = (error, status = 500, extra = {}) => json({ error, ...extra }, status);
export const settle = async () => { for (let index = 0; index < 10; index++) await new Promise((resolve) => setImmediate(resolve)); };

/** What GET /api/sessions/[id] answers for `sid`, with `overrides` on top (`context` merged). */
export function sessionRead(sid, overrides = {}) {
  const { context, ...rest } = overrides;
  return {
    sessionId: sid,
    filePath: `/${sid}.jsonl`,
    leafId: null,
    tree: [],
    treeFormat: "summary",
    ...rest,
    context: {
      messages: [],
      entryIds: [],
      oldestEntryId: null,
      hasMore: false,
      turnsBefore: 0,
      thinkingLevel: "off",
      model: null,
      ...context,
    },
  };
}

export class StubEventSource {
  static instances = [];
  readyState = 0;
  onmessage = null;
  onerror = null;
  constructor(url) { this.url = url; StubEventSource.instances.push(this); }
  close() { this.readyState = 2; }
  emit(event) {
    this.readyState = 1;
    this.onmessage?.({ data: JSON.stringify(event) });
  }
}

/**
 * Renders useAgentSession for `session` (an existing session's row), or a fresh
 * composer when `session` is null (`newSessionCwd` "/project", draft key "new:draft").
 * `props` are more hook options. `server` is the scripted server, which a test
 * may change at any point:
 * - `read(sid, url)` answers a session read, `state(sid)` its state read, `status(sid, url)`
 *   a GET /api/agent/[id] (the status reads and the agent_end read);
 * - `commands[type](command, sid)` answers a POST /api/agent/[id]: its `data`, or a
 *   Response (a refusal), or a promise of either; it may throw (no network);
 * - `newSessionId` is what /api/agent/new starts; `models` what /api/models lists.
 * Unless `connect` is false, the session's stream connects idle once rendered.
 */
export async function renderSession(t, {
  session = { id: "s1", cwd: "/project", path: "/s1.jsonl", name: "s1" },
  props = {},
  server: serverOverrides = {},
  connect = true,
} = {}) {
  const saved = { fetch: globalThis.fetch, EventSource: globalThis.EventSource, document: globalThis.document, window: globalThis.window };
  globalThis.document ??= Object.assign(new EventTarget(), { visibilityState: "visible" });
  globalThis.window ??= new EventTarget();
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const server = {
    read: (sid) => sessionRead(sid),
    state: () => ({ running: false }),
    status: () => ({ running: false }),
    commands: {},
    newSessionId: "s1",
    models: { models: {}, modelList: [] },
    ...serverOverrides,
  };
  const requests = [];
  const readSessions = new Set();
  const answer = async (url, command) => {
    const [path] = url.split("?");
    const [, api, area, rawId, sub] = path.split("/");
    if (api !== "api") return {};
    const sid = rawId && decodeURIComponent(rawId);
    if (area === "models") return server.models;
    if (area === "agent" && sid === "new") return { sessionId: server.newSessionId };
    if (area === "agent" && sub === "lease") return { success: true, running: false, awaitingInput: false, subagentsActive: false };
    if (area === "agent" && sid && !sub && command) {
      const handler = server.commands[command.type];
      const data = handler ? await handler(command, sid) : null;
      return data instanceof Response ? data : { success: true, data: data ?? null };
    }
    if (area === "agent" && sid && !sub) return server.status(sid, url);
    if (area === "sessions" && sid && sub === "state") return server.state(sid);
    if (area === "sessions" && sid && !sub) {
      readSessions.add(sid);
      return server.read(sid, url);
    }
    return {};
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const command = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ url, command });
    const reply = await answer(url, command);
    return reply instanceof Response ? reply : json(reply);
  };
  StubEventSource.instances = [];
  globalThis.EventSource = StubEventSource;
  const sources = StubEventSource.instances;

  let hookProps = session
    ? { session, newSessionCwd: null, newSessionDraftKey: null, t: (key) => key, ...props }
    : { session: null, newSessionCwd: "/project", newSessionDraftKey: "new:draft", t: (key) => key, ...props };
  const hook = renderHook(useAgentSession, hookProps);
  /** Renders again with these options changed. */
  const rerender = (changed) => {
    hookProps = { ...hookProps, ...changed };
    hook.rerender(hookProps);
  };
  let unmounted = false;
  const unmount = () => {
    if (unmounted) return;
    unmounted = true;
    hook.unmount();
  };
  let tornDown = false;
  /** Runs at the test's end; call it sooner to render another session in the same test. */
  const teardown = async () => {
    if (tornDown) return;
    tornDown = true;
    unmount();
    for (const source of sources) source.close();
    mock.timers.reset();
    await settle();
    for (const sid of readSessions) deleteSessionViewSnapshot(sid);
    Object.assign(globalThis, saved);
  };
  t.after(teardown);

  /** Lets the hook's requests and effects run, then renders what they changed. */
  const step = async () => { await settle(); hook.flush(); };
  const open = () => sources.filter((source) => source.readyState !== 2);
  /** Sends events down the session's open stream. */
  const emit = async (...events) => {
    const source = open().at(-1);
    if (!source) throw new Error("no open event stream");
    for (const event of events) source.emit(event);
    await step();
  };
  const tick = async (ms) => { mock.timers.tick(ms); await step(); };
  /** POSTed commands, `{ sid, ...command }`, oldest first. */
  const commands = () => requests
    .filter((request) => request.command && request.url.startsWith("/api/agent/") && request.url !== "/api/agent/new")
    .map((request) => ({ sid: decodeURIComponent(request.url.split("/")[3]), ...request.command }));
  const notices = () => hook.result.notices.map(({ type, message }) => ({ type, message }));

  await step();
  if (connect && session) await emit({ type: "connected", sessionId: session.id, isStreaming: false });
  return { hook, server, requests, sources, open, emit, step, tick, commands, notices, rerender, unmount, teardown };
}

/** A promise with its resolve and reject, for a reply a test hands out later. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
