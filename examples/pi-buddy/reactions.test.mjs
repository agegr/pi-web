import assert from "node:assert/strict";
import test from "node:test";
import buddy from "./extension.ts";
import { reactions } from "./src/reactions.js";

function panel(t, props, reduced = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const modes = [];
  let manual;
  const controls = reactions(
    props,
    (mode, pinned) => {
      modes.push(mode);
      manual = pinned;
    },
    () => reduced,
  );
  return { modes, controls, isManual: () => manual, tick: (ms) => t.mock.timers.tick(ms) };
}

test("only a normal settlement triggers one bow, never a reconnect or an interrupted run", (t) => {
  const done = { active: false, phase: "completed" };
  const { modes, controls, tick } = panel(t, done);
  controls.update(done);
  assert.deepEqual(modes, ["idle"]);
  controls.update({ active: true });
  controls.update(done);
  controls.update(done);
  assert.deepEqual(modes, ["idle", "typing", "bowing"]);
  tick(3000);
  controls.update(done);
  assert.deepEqual(modes, ["idle", "typing", "bowing", "idle"]);
  controls.update({ active: true });
  controls.update({ active: false });
  assert.deepEqual(modes.slice(-2), ["typing", "idle"]);
  controls.update({ active: true });
  controls.update(done);
  controls.update({ active: true, phase: "waiting" });
  controls.tap("computer");
  tick(6000);
  assert.equal(modes.at(-1), "waiting");
  controls.update({ active: false, phase: "failed" });
  tick(3600);
  assert.deepEqual(modes.slice(-2), ["failed", "idle"]);
});

test("a manual pose survives changes in the current run, including settlement", (t) => {
  const { modes, controls, tick, isManual } = panel(t, { active: true });
  controls.select("waiting");
  controls.update({ active: true, phase: "tool" });
  controls.update({ active: false, phase: "completed" });
  tick(150000);
  assert.deepEqual(modes, ["typing", "waiting"]);
  assert.equal(isManual(), true);
  controls.update({ active: true });
  assert.equal(modes.at(-1), "typing");
  assert.equal(isManual(), false);
});

test("auto immediately shows the latest live phase and never replays a missed outcome", (t) => {
  const { modes, controls, isManual } = panel(t, { active: true, phase: "tool" });
  controls.select("idle");
  controls.update({ active: true, phase: "waiting" });
  assert.equal(isManual(), true);
  controls.select("auto");
  assert.equal(isManual(), false);
  assert.deepEqual(modes, ["tool", "idle", "waiting"]);
  controls.select("compacting");
  controls.update({ active: false, phase: "completed" });
  controls.select("auto");
  assert.deepEqual(modes.slice(-2), ["compacting", "idle"]);
});

test("manual poses can be held, and a temporary keyboard visit returns to them", (t) => {
  const { modes, controls, tick, isManual } = panel(t);
  for (const pose of ["idle", "typing", "tool", "compacting", "waiting", "failed"]) {
    controls.select(pose);
    tick(120000);
    assert.equal(modes.at(-1), pose);
    assert.equal(isManual(), true);
  }
  controls.tap("computer");
  tick(5000);
  assert.deepEqual(modes.slice(-2), ["typing", "failed"]);
  controls.select("auto");
  assert.equal(isManual(), false);
});

test("manual sitting and bowing play once, then follow the latest Pi state", (t) => {
  const { modes, controls, tick, isManual } = panel(t);
  controls.select("sitting");
  assert.equal(isManual(), true);
  tick(20000);
  assert.equal(isManual(), false);
  controls.update({ active: true });
  controls.select("bowing");
  controls.update({ active: true, phase: "tool" });
  tick(3000);
  assert.equal(isManual(), false);
  assert.deepEqual(modes, ["idle", "sitting", "idle", "typing", "bowing", "tool"]);
});

test("two minutes of idle and twenty seconds sitting repeat without user input", (t) => {
  const { modes, tick, isManual } = panel(t);
  for (let i = 0; i < 3; i++) {
    tick(119999);
    assert.equal(modes.at(-1), "idle");
    tick(1);
    assert.equal(modes.at(-1), "sitting");
    assert.equal(isManual(), false);
    tick(19999);
    assert.equal(modes.at(-1), "sitting");
    tick(1);
  }
  assert.deepEqual(modes, ["idle", "sitting", "idle", "sitting", "idle", "sitting", "idle"]);
});

test("touch or work interrupts sitting and no timer survives disposal", (t) => {
  const { modes, controls, tick } = panel(t);
  tick(120000);
  controls.tap("head");
  assert.deepEqual(modes, ["idle", "sitting", "idle"]);
  controls.tap("computer");
  tick(4999);
  assert.equal(modes.at(-1), "typing");
  tick(1);
  tick(120000);
  tick(20000);
  assert.deepEqual(modes.slice(-3), ["idle", "sitting", "idle"]);
  tick(120000);
  controls.update({ active: true });
  tick(20000);
  assert.equal(modes.at(-1), "typing");
  controls.update({ active: false });
  controls.dispose();
  tick(120000);
  assert.equal(modes.at(-1), "idle");
});

test("reduced motion skips automatic sitting and bowing", (t) => {
  const { modes, controls, tick } = panel(t, undefined, true);
  tick(120000);
  controls.update({ active: true });
  controls.update({ active: false, phase: "completed" });
  assert.deepEqual(modes, ["idle", "typing", "idle"]);
});

test("parallel tools, questions and compaction do not overwrite one another", async () => {
  const handlers = {};
  const snapshots = [];
  let open, read, close;
  buddy({
    on: (name, handler) => {
      handlers[name] = handler;
    },
    registerCommand: (_, command) => {
      open = command.handler;
    },
    events: {
      emit: (_, claim) => {
        read = claim.props;
      },
    },
  });
  const ui = {
    custom: (factory) =>
      new Promise((resolve) => {
        close = resolve;
        factory({ requestRender: () => snapshots.push(read()) }, null, null, resolve);
      }),
  };
  const mounted = open("", { mode: "tui", ui });
  handlers.agent_start();
  handlers.tool_execution_start({ toolCallId: "a", toolName: "read" });
  handlers.tool_execution_start({ toolCallId: "b", toolName: "write" });
  handlers.tool_execution_start({ toolCallId: "q", toolName: "ask_user" });
  handlers.tool_execution_end({ toolCallId: "a" });
  handlers.session_before_compact();
  handlers.session_compact_failed({ aborted: true });
  handlers.tool_execution_end({ toolCallId: "q" });
  handlers.tool_execution_end({ toolCallId: "b" });
  handlers.agent_before_settle({ outcome: "error" });
  handlers.agent_start();
  handlers.agent_before_settle({ outcome: "completed" });
  handlers.agent_settled({ aborted: false });
  assert.deepEqual(
    snapshots.map((s) => s.phase),
    [undefined, "tool", "waiting", "compacting", "waiting", "tool", undefined, "completed"],
  );
  handlers.session_before_compact();
  assert.deepEqual(read(), { active: true, phase: "compacting" });
  handlers.session_compact();
  assert.deepEqual(read(), { active: false });
  handlers.session_before_compact();
  handlers.session_compact_failed({ aborted: false });
  assert.deepEqual(read(), { active: false, phase: "failed" });
  handlers.session_before_compact();
  handlers.session_compact_failed({ aborted: true });
  assert.deepEqual(read(), { active: false });
  close();
  await mounted;
});

test("a visit to the bench or a gift restarts the two-minute rest countdown", (t) => {
  const { modes, controls, tick } = panel(t);
  tick(119000);
  controls.tap("bench");
  tick(119000);
  controls.tap("flower");
  tick(119999);
  assert.deepEqual(modes, ["idle"]);
  tick(1);
  assert.equal(modes.at(-1), "sitting");
  controls.dispose();
});
