import assert from "node:assert/strict";
import test from "node:test";
import { renderSession } from "./__fixtures__/agent-session-harness.mjs";

// The retry banner (the hook's retryInfo) through one run that fails, waits and
// retries, and through a compaction whose summarizer call does: the events come
// down the session's stream while a run is under way.
async function running(t) {
  const session = await renderSession(t, { connect: false });
  await session.emit({ type: "connected", sessionId: "s1", isStreaming: true });
  assert.equal(session.hook.result.agentRunning, true);
  return { emit: session.emit, banner: () => session.hook.result.retryInfo };
}

test("the retry banner shows while a retry waits and goes once the retried run starts", async (t) => {
  const { emit, banner } = await running(t);
  await emit({ type: "agent_end", willRetry: true });
  await emit({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "overloaded" });
  assert.deepEqual({ ...banner() }, { attempt: 1, maxAttempts: 3, errorMessage: "overloaded" });
  // pi emits the successful auto_retry_end only after the retry's first complete reply.
  await emit({ type: "agent_start" });
  assert.equal(banner(), null);
  await emit({ type: "auto_retry_end", success: true, attempt: 1 });
  assert.equal(banner(), null);
});

test("a summarizer's retry wait shows in the banner until its next attempt starts or the retries finish", async (t) => {
  const { emit, banner } = await running(t);
  await emit({ type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "503 overloaded" });
  assert.deepEqual({ ...banner() }, { attempt: 1, maxAttempts: 3, errorMessage: "503 overloaded" });
  await emit({ type: "summarization_retry_attempt_start", reason: "manual", source: "compaction" });
  assert.equal(banner(), null);
  await emit({ type: "summarization_retry_scheduled", attempt: 2, maxAttempts: 3, delayMs: 4000, errorMessage: "503 overloaded" });
  assert.equal(banner()?.attempt, 2);
  await emit({ type: "summarization_retry_finished" });
  assert.equal(banner(), null);
});

test("the compaction's end clears a summarizer's banner when the stream missed its retry finishing", async (t) => {
  const { emit, banner } = await running(t);
  await emit({ type: "summarization_retry_scheduled", attempt: 1, maxAttempts: 3, delayMs: 2000, errorMessage: "503 overloaded" });
  // The stream was down for summarization_retry_attempt_start and _finished.
  await emit({ type: "compaction_end", reason: "manual", result: { summary: "the summary" } });
  assert.equal(banner(), null);
});
