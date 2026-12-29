import test from "node:test";
import assert from "node:assert/strict";

async function loadSubject() {
  return import("./chat-lazy-load.ts");
}

test("restores the viewport after prepending content", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  const savedDistance = captureScrollDistance(2000, 500);

  assert.equal(savedDistance, 1500);
  assert.equal(restoreScrollTop(2500, savedDistance), 1000);
});

test("restores top and bottom boundary positions", async () => {
  const { captureScrollDistance, restoreScrollTop } = await loadSubject();
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 0)), 1000);
  assert.equal(restoreScrollTop(3000, captureScrollDistance(2000, 2000)), 3000);
});

test("treats only the real message tail as live-follow attached", async () => {
  const {
    CHAT_SCROLL_REATTACH_TOLERANCE,
    CHAT_SCROLL_TAIL_TOLERANCE,
    getLiveFollowAttached,
    isScrollAtTail,
  } = await loadSubject();

  assert.equal(CHAT_SCROLL_TAIL_TOLERANCE, 8);
  assert.equal(CHAT_SCROLL_REATTACH_TOLERANCE, 96);
  assert.deepEqual(
    [392, 391.99, 400].map((scrollTop) => isScrollAtTail(scrollTop, 600, 1000)),
    [true, false, true],
  );
  assert.equal(isScrollAtTail(0, 600, 400), true);

  // Layout growth alone must not detach a view that was already following.
  assert.equal(getLiveFollowAttached(true, 400, 400, 600, 1040), true);
  // Any upward movement outside the strict tail tolerance detaches, even inside
  // the wider downward-only reattach window.
  assert.equal(getLiveFollowAttached(true, 400, 380, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 380, 370, 600, 1000), false);
  // A detached view stays detached until downward movement enters the reattach window.
  assert.equal(getLiveFollowAttached(false, 280, 303, 600, 1000), false);
  assert.equal(getLiveFollowAttached(false, 303, 304, 600, 1000), true);
  // Reaching the old tail still reattaches after one to four new rendered lines.
  for (const lines of [1, 2, 3, 4]) {
    assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1000 + lines * 24), true);
  }
  assert.equal(getLiveFollowAttached(false, 380, 400, 600, 1120), false);
  // Streaming growth without downward user movement must not reattach.
  assert.equal(getLiveFollowAttached(false, 400, 400, 600, 1096), false);
  assert.equal(getLiveFollowAttached(false, 391, 392, 600, 1000), true);
});

test("shows the scroll-to-latest affordance only when the tail is out of reach", async () => {
  const { shouldShowScrollToLatest } = await loadSubject();

  // A view already at, or within the tail tolerance of, the live edge has
  // nothing to jump to.
  assert.equal(shouldShowScrollToLatest(400, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(392, 600, 1000), false);
  assert.equal(shouldShowScrollToLatest(391.99, 600, 1000), true);

  // No overflow means there is no tail to return to.
  assert.equal(shouldShowScrollToLatest(0, 600, 600), false);
  assert.equal(shouldShowScrollToLatest(0, 600, 400), false);

  // Scrolled up anywhere above the tolerance shows the button.
  assert.equal(shouldShowScrollToLatest(0, 600, 1000), true);
  assert.equal(shouldShowScrollToLatest(300, 600, 4000), true);
});

test("prompt anchor spacer uses the rendered content end", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const initial = getPromptAnchorSpacerHeight(400, 700, 600);
  const afterRender = getPromptAnchorSpacerHeight(400, 700, 600);

  assert.equal(initial, 300);
  assert.equal(afterRender, initial);
});

test("prompt anchor spacer includes the viewport deficit for short conversations", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const targetTop = 168;
  const clientHeight = 579;

  let contentHeight = 411;
  let spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 336);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 24;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 312);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);
});

test("prompt anchor spacer clamps at zero once content can reach the target", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  assert.equal(getPromptAnchorSpacerHeight(100, 750, 600), 0);
  assert.equal(getPromptAnchorSpacerHeight(-20, 200, 600), 0);
});

test("prompt anchor spacer rounds fractional layout measurements up", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  assert.equal(getPromptAnchorSpacerHeight(400.25, 700, 600), 301);
});

test("streaming content consumes the prompt anchor before advancing the tail", async () => {
  const { getPromptAnchorSpacerHeight } = await loadSubject();
  const targetTop = 400;
  const clientHeight = 600;

  let contentHeight = 700;
  let spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 300);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 120;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 180);
  assert.equal(contentHeight + spacerHeight - clientHeight, targetTop);

  contentHeight += 180;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 0);
  assert.equal(contentHeight - clientHeight, targetTop);

  contentHeight += 40;
  spacerHeight = getPromptAnchorSpacerHeight(targetTop, contentHeight, clientHeight);
  assert.equal(spacerHeight, 0);
  assert.equal(contentHeight - clientHeight, targetTop + 40);
});

// A transcript whose rows are laid out at the given viewport positions.
function transcript({ scrollTop = 500, clientHeight = 600, scrollHeight = 4000, viewportTop = 100, rows }) {
  const container = {
    scrollTop,
    clientHeight,
    scrollHeight,
    getBoundingClientRect: () => ({ top: viewportTop }),
  };
  // A row given `steps` is a stretch of a running turn's steps, with rows of its own.
  const measured = [];
  const element = ({ entryId, rect, steps }) => ({
    dataset: { entryId },
    classList: { contains: (name) => Boolean(steps) && name === "transcript-steps" },
    children: (steps ?? []).map(element),
    getBoundingClientRect: () => { measured.push(entryId); return rect; },
  });
  return { container, rows: { children: rows.map(element) }, measured };
}

test("anchors the first entry row reaching into the view, skipping a leading group", async () => {
  const { captureScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [
      { entryId: undefined, rect: { top: 20, bottom: 80 } },
      { entryId: "answer", rect: { top: 80, bottom: 200 } },
      { entryId: "next", rect: { top: 200, bottom: 400 } },
    ],
  });

  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, "answer");
  assert.equal(anchor.offset, -20);
});

test("keeps the reader's entry row in place when rows land above it, even as a rebuilt node", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [
      { entryId: "group", rect: { top: 40, bottom: 80 } },
      { entryId: "answer", rect: { top: 80, bottom: 400 } },
    ],
  });
  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, "answer");

  // The landing rebuilds the row's element (a leading turn merged with its
  // anchor) and inserts 2000px of older rows above: the entry id finds the new
  // element, and the extra 600px below the reader must not move them either.
  const landed = transcript({
    scrollHeight: 6600,
    rows: [
      { entryId: "older", rect: { top: -2080, bottom: 20 } },
      { entryId: "answer", rect: { top: 2080, bottom: 2400 } },
      { entryId: "below", rect: { top: 2400, bottom: 2600 } },
    ],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 2500);
});

test("reads and restores a place inside a running turn's steps, measuring none of those above the view", async () => {
  const { captureScrollAnchor, restoreScrollAnchor, transcriptEntryRow, transcriptScrollCandidates } = await loadSubject();
  const above = { rect: { top: -900, bottom: 60 }, steps: [{ entryId: "s1", rect: { top: -900, bottom: 0 } }, { entryId: "s2", rect: { top: 0, bottom: 60 } }] };
  const inView = { rect: { top: 60, bottom: 900 }, steps: [{ entryId: "s3", rect: { top: 60, bottom: 90 } }, { entryId: "s4", rect: { top: 90, bottom: 300 } }, { entryId: "s5", rect: { top: 300, bottom: 900 } }] };
  const { container, rows, measured } = transcript({ rows: [above, inView] });
  const anchor = captureScrollAnchor(container, rows);
  assert.deepEqual([anchor.entryId, anchor.offset], ["s4", -10]);
  assert.deepEqual(transcriptScrollCandidates(rows, 100).map(({ entryId }) => entryId), ["s3", "s4", "s5"]);
  assert.ok(!measured.includes("s1") && !measured.includes("s2"), "a stretch skipped off screen stays skipped");
  assert.equal(transcriptEntryRow(rows, "s2").dataset.entryId, "s2");
  assert.equal(transcriptEntryRow(rows, "gone"), undefined);

  const landed = transcript({ rows: [{ entryId: "older", rect: { top: 0, bottom: 500 } }, { rect: { top: 500, bottom: 1400 }, steps: [{ entryId: "s4", rect: { top: 590, bottom: 800 } }] }] });
  restoreScrollAnchor(landed.container, landed.rows, anchor);
  assert.equal(landed.container.scrollTop, 1000);
});

test("falls back to the distance from the bottom when the anchored entry is gone", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    rows: [{ entryId: "answer", rect: { top: 80, bottom: 400 } }],
  });
  const anchor = captureScrollAnchor(container, rows);

  const landed = transcript({
    scrollHeight: 6600,
    rows: [{ entryId: "other", rect: { top: 2080, bottom: 2400 } }],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 3100);
});

test("holds a reader at the tail by the distance from the bottom", async () => {
  const { captureScrollAnchor, restoreScrollAnchor } = await loadSubject();
  const { container, rows } = transcript({
    scrollTop: 3400,
    rows: [{ entryId: "answer", rect: { top: 80, bottom: 400 } }],
  });
  const anchor = captureScrollAnchor(container, rows);
  assert.equal(anchor.entryId, null);

  const landed = transcript({
    scrollHeight: 6600,
    rows: [{ entryId: "answer", rect: { top: 2080, bottom: 2400 } }],
  });
  restoreScrollAnchor(landed.container, landed.rows, anchor);

  assert.equal(landed.container.scrollTop, 6000);
});

test("a read under loaded history starts where that starts, whatever window it came with", async () => {
  const { fromLoadedStart } = await loadSubject();
  const window = (ids, above) => ({ messages: ids.map((id) => `message ${id}`), entryIds: ids, ...above });
  const paged = window(["e3", "e4", "e5", "e6"], { oldestEntryId: "e3", hasMore: true, turnsBefore: 1 });
  const ids = (read, loaded = paged) => {
    const { messages, entryIds, oldestEntryId, hasMore, turnsBefore } = fromLoadedStart(read, loaded);
    assert.deepEqual(messages, entryIds.map((id) => `message ${id}`), "messages and ids stay in step");
    return [entryIds.join(" "), oldestEntryId, hasMore, turnsBefore];
  };

  // The usual one: a page from the end, below what the reader loaded.
  assert.deepEqual(ids(window(["e5", "e6", "e7"], { oldestEntryId: "e5", hasMore: true, turnsBefore: 2 })), ["e3 e4 e5 e6 e7", "e3", true, 1]);
  // One that reaches further up than what is loaded.
  assert.deepEqual(ids(window(["e1", "e2", "e3", "e4", "e5", "e6", "e7"], { oldestEntryId: "e1", hasMore: false, turnsBefore: 0 })), ["e3 e4 e5 e6 e7", "e3", true, 1]);
  // A run's own messages have no id yet: the read has them.
  const live = { ...paged, messages: [...paged.messages, "message e7", "message e8"] };
  assert.deepEqual(ids(window(["e6", "e7", "e8"], { oldestEntryId: "e6", hasMore: true, turnsBefore: 2 }), live), ["e3 e4 e5 e6 e7 e8", "e3", true, 1]);
  // Nothing in common: another branch, or a gap between the two.
  const apart = window(["e9", "e10"], { oldestEntryId: "e9", hasMore: true, turnsBefore: 4 });
  assert.equal(fromLoadedStart(apart, paged), apart);
  const none = window([], { oldestEntryId: null, hasMore: false, turnsBefore: 0 });
  assert.equal(fromLoadedStart(apart, none), apart);
  assert.equal(fromLoadedStart(none, paged), none);
});
