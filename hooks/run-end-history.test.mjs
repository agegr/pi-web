import assert from "node:assert/strict";
import test from "node:test";
import { jiti, renderSession, sessionRead } from "./__fixtures__/agent-session-harness.mjs";

// A run's end reads the session again and shows its last page, so a chat left
// open does not grow with every run. A reader who scrolled up keeps what is
// loaded above that page: it was gone, and they stood at the end.

const { getSessionViewSnapshot } = await jiti.import("@/lib/session-view-cache");

const PAGE = 50;
const entry = (n) => [`e${n}`, n % 2
  ? { role: "user", content: `prompt ${n}`, timestamp: n }
  : { role: "assistant", content: [{ type: "text", text: `answer ${n}` }], timestamp: n }];

/** A session of 80 entries, all paged in, with a run under way; `run(n)` ends one that added n entries. */
async function setup(t) {
  const reader = { up: false };
  const file = Array.from({ length: 80 }, (_, i) => entry(i + 1));
  const asked = [];
  const session = await renderSession(t, {
    props: { isReadingHistory: () => reader.up },
    server: {
      state: () => ({ running: true, state: { isStreaming: true } }),
      status: () => ({ running: true, state: { isStreaming: true } }),
      read: (sid, url) => {
        const tail = new URL(url, "http://pi.test").searchParams.get("tail");
        asked.push(tail);
        const window = file.slice(asked.length === 1 ? 0 : -(Number(tail) || PAGE));
        const above = file.length - window.length;
        return sessionRead(sid, {
          leafId: file.at(-1)[0],
          snapshotRevision: `r${file.length}`,
          context: {
            messages: window.map(([, message]) => message), entryIds: window.map(([id]) => id),
            oldestEntryId: window[0][0], hasMore: above > 0, turnsBefore: above / 2,
          },
        });
      },
    },
  });
  const { hook, emit } = session;
  const run = async (count) => {
    await emit({ type: "agent_start" });
    for (let i = 0; i < count; i++) {
      file.push(entry(file.length + 1));
      await emit({ type: "message_end", message: file.at(-1)[1] });
    }
    await emit({ type: "agent_end" });
  };
  const shown = () => {
    const { messages, entryIds, historyCursor, hasEarlierMessages, earlierTurnCount } = hook.result;
    const texts = messages.map((message) => (message.role === "user" ? message.content : message.content[0].text));
    assert.deepEqual(texts, entryIds.map((id) => `${Number(id.slice(1)) % 2 ? "prompt" : "answer"} ${id.slice(1)}`), "messages and ids stay in step");
    const cached = getSessionViewSnapshot("s1");
    assert.deepEqual(cached.entryIds, entryIds);
    assert.equal(cached.messages.length, messages.length);
    assert.equal(cached.oldestEntryId, historyCursor);
    return [entryIds[0], entryIds.at(-1), entryIds.length, historyCursor, hasEarlierMessages, earlierTurnCount];
  };
  assert.deepEqual(shown(), ["e1", "e80", 80, "e1", false, 0]);
  return { reader, asked, run, shown };
}

test("a run's end leaves a reader at the tail with the last page", async (t) => {
  const { asked, run, shown } = await setup(t);
  await run(4);
  assert.deepEqual(shown(), ["e35", "e84", PAGE, "e35", true, 17]);
  assert.equal(asked.at(-1), null);
});

test("a run's end keeps the history above a reader who scrolled up, until they are at the tail again", async (t) => {
  const { reader, asked, run, shown } = await setup(t);
  reader.up = true;
  await run(4);
  assert.deepEqual(shown(), ["e1", "e84", 84, "e1", false, 0]);
  // A run longer than a page: the read reaches down to what was loaded before it.
  await run(60);
  assert.equal(asked.at(-1), String(PAGE + 60));
  assert.deepEqual(shown(), ["e1", "e144", 144, "e1", false, 0]);

  reader.up = false;
  await run(2);
  assert.deepEqual(shown(), ["e97", "e146", PAGE, "e97", true, 48]);
});
