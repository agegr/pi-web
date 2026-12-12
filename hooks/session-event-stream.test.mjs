import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createJiti } from "jiti";

// useSessionEventStream: a session the page left mid-run (a fresh composer took
// its place) keeps its stream for a grace after the run, then the server's state
// decides through checkGraceEnd(). The hidden page's release and the lease are
// covered through the whole session hook in hidden-page-stream.test.mjs.
const shimPath = fileURLToPath(new URL("./__fixtures__/react-hook-shim.mjs", import.meta.url));
const jiti = createJiti(import.meta.url, { tsconfigPaths: true, alias: { react: shimPath } });
const { renderHook } = await import(pathToFileURL(shimPath).href);
const { useSessionEventStream } = await jiti.import("./useSessionEventStream.ts");

// useSessionEventStream's EVENT_STREAM_IDLE_GRACE_MS and EVENT_STREAM_GRACE_POLL_MS.
const GRACE_MS = 30_000;
const POLL_MS = 600;

const settle = async () => { for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve)); };

function setup(t, outcomes) {
  mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.after(() => mock.timers.reset());
  const sources = [];
  globalThis.EventSource = class {
    readyState = 0;
    onmessage = null;
    onerror = null;
    constructor(url) { this.url = url; sources.push(this); }
    close() { this.readyState = 2; }
  };
  const checks = [];
  const ref = (current) => ({ current });
  const refs = {
    sessionIdRef: ref("s1"),
    sessionPropIdRef: ref(null),
    endedSessionRef: ref(null),
    sessionHookMountedRef: ref(true),
    agentRunningRef: ref(true),
    bashRunningRef: ref(false),
    isCompactingRef: ref(false),
    extensionUiCountRef: ref(0),
  };
  const hook = renderHook(useSessionEventStream, {
    selectedSessionId: null,
    idle: true,
    ...refs,
    toolClocks: new Map(),
    activeToolResults: new Map(),
    onEvent() {},
    async checkGraceEnd(sid, isCurrent) {
      checks.push(sid);
      const outcome = outcomes.shift();
      if (typeof outcome === "function") return outcome(isCurrent);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    onReattached() {},
  });
  // The run's stream is open; the run ends while the page shows a fresh composer.
  void hook.result.ensureEventsConnected("s1").catch(() => {});
  refs.agentRunningRef.current = false;
  const tick = async (ms) => { mock.timers.tick(ms); await settle(); };
  return { stream: hook.result, refs, sources, checks, tick };
}

test("a left session's stream closes once the grace finds nothing under way", async (t) => {
  const { stream, sources, checks, tick } = setup(t, ["close"]);
  stream.scheduleEventStreamClose("s1");
  await tick(GRACE_MS - 1);
  assert.deepEqual(checks, []);
  assert.equal(sources[0].readyState, 0);
  await tick(1);
  assert.deepEqual(checks, ["s1"]);
  assert.equal(sources[0].readyState, 2);
});

test("a compaction, or a state that cannot be read, checks again", async (t) => {
  const { stream, sources, checks, tick } = setup(t, ["poll", new Error("offline"), "close"]);
  stream.scheduleEventStreamClose("s1");
  await tick(GRACE_MS);
  await tick(POLL_MS);
  assert.equal(checks.length, 2);
  assert.equal(sources[0].readyState, 0);
  await tick(POLL_MS);
  assert.equal(checks.length, 3);
  assert.equal(sources[0].readyState, 2);
});

test("a run under way keeps the stream and ends the grace", async (t) => {
  const { stream, sources, checks, tick } = setup(t, ["keep"]);
  stream.scheduleEventStreamClose("s1");
  await tick(GRACE_MS);
  // Short of the stream's own readiness timeout (60 s).
  await tick(POLL_MS * 10);
  assert.equal(checks.length, 1);
  assert.equal(sources[0].readyState, 0);
});

test("a grace cancelled while its check is out leaves the stream", async (t) => {
  let cancel;
  const { stream, sources, checks, tick } = setup(t, [(isCurrent) => {
    cancel();
    assert.equal(isCurrent(), false);
    return "close";
  }]);
  cancel = stream.cancelEventStreamGrace;
  stream.scheduleEventStreamClose("s1");
  await tick(GRACE_MS);
  assert.equal(checks.length, 1);
  assert.equal(sources[0].readyState, 0);
});

test("the selected session keeps its stream without a grace", async (t) => {
  const { stream, refs, sources, checks, tick } = setup(t, ["close"]);
  stream.scheduleEventStreamClose("s1");
  // The page selected s1 again before the grace ended: a new schedule cancels it.
  refs.sessionPropIdRef.current = "s1";
  stream.scheduleEventStreamClose("s1");
  await tick(GRACE_MS);
  assert.deepEqual(checks, []);
  assert.equal(sources[0].readyState, 0);
});
