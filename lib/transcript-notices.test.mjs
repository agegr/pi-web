import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { createJiti } from "jiti";
import { SettingsManager } from "@earendil-works/pi-coding-agent";

const agentDir = await mkdtemp(path.join(os.tmpdir(), "pi-web-transcript-notices-"));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
process.env.PI_CODING_AGENT_DIR = agentDir;
test.after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(agentDir, { recursive: true, force: true });
});

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const {
  attachTranscriptNotices,
  collectLiveAssistantNotices,
  collectLiveSessionNotices,
  collectTranscriptNotices,
  readSessionTranscriptNotices,
  readNoticeSettings,
  scanCacheMisses,
  withSessionPrices,
} = await jiti.import("./transcript-notices-server.ts");
const {
  formatCacheWarmCost,
  formatNoticeTokens,
  getTranscriptNotices,
  summarizeCacheMisses,
} = await jiti.import("./transcript-notices.ts");

// The SDK modules the port follows, loaded from the installed package.
const sdkDir = path.dirname(findPackageJSON("@earendil-works/pi-coding-agent", import.meta.url));
const sdkCacheStats = await import(pathToFileURL(path.join(sdkDir, "dist/core/cache-stats.js")).href);
const sdkFooter = await import(pathToFileURL(path.join(sdkDir, "dist/modes/interactive/components/footer.js")).href);

const MODELS = {
  getModel: (provider, id) => (provider === "anthropic" && id === "opus" ? { cost: { cacheRead: 1.5 } } : undefined),
};
const T0 = Date.parse("2026-10-15T10:00:00.000Z");

/** A usage with the given token buckets, priced at $15/M input, $18.75/M write, $1.5/M read. */
function usage({ input = 0, output = 100, cacheRead = 0, cacheWrite = 0 } = {}) {
  const cost = {
    input: input * 15e-6,
    output: output * 75e-6,
    cacheRead: cacheRead * 1.5e-6,
    cacheWrite: cacheWrite * 18.75e-6,
  };
  return { input, output, cacheRead, cacheWrite, cost: { ...cost, total: cost.input + cost.output + cost.cacheRead + cost.cacheWrite } };
}

let nextId = 0;
function entryBase(type, parentId, minutes) {
  nextId += 1;
  return { type, id: `e${nextId}`, parentId, timestamp: new Date(T0 + minutes * 60_000).toISOString() };
}
function user(parentId, minutes = 0) {
  return { ...entryBase("message", parentId, minutes), message: { role: "user", content: "hi", timestamp: T0 + minutes * 60_000 } };
}
function assistant(parentId, minutes, u, extra = {}) {
  return {
    ...entryBase("message", parentId, minutes),
    message: {
      role: "assistant",
      provider: "anthropic",
      model: "opus",
      content: [{ type: "text", text: "ok" }],
      stopReason: "stop",
      timestamp: T0 + minutes * 60_000,
      usage: u,
      ...extra,
    },
  };
}
function toolResult(parentId, minutes) {
  return { ...entryBase("message", parentId, minutes), message: { role: "toolResult", toolCallId: "c1", content: [], timestamp: T0 + minutes * 60_000 } };
}
function cacheWarm(parentId, minutes, u, note) {
  return { ...entryBase("usage", parentId, minutes), kind: "cache_warm", provider: "anthropic", model: "opus", usage: u, ...(note ? { note } : {}) };
}
function compaction(parentId, minutes, u) {
  return { ...entryBase("compaction", parentId, minutes), summary: "s", firstKeptEntryId: parentId, tokensBefore: 120_000, ...(u ? { usage: u } : {}) };
}

/** Each entry's parent is the one before it. */
function chain(...makers) {
  const entries = [];
  for (const make of makers) entries.push(make(entries.at(-1)?.id ?? null));
  return entries;
}

function scenario() {
  return chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, usage({ input: 500, cacheWrite: 60_000 })),
    (p) => assistant(p, 1, usage({ input: 300, cacheRead: 60_000, cacheWrite: 2_000 })),
    (p) => toolResult(p, 1),
    (p) => cacheWarm(p, 4, usage({ cacheRead: 62_000, output: 1 }), "idle"),
    // A total miss after 12 minutes: nothing read, everything written again.
    (p) => assistant(p, 16, usage({ input: 200, cacheWrite: 64_000 })),
    (p) => user(p, 17),
    // A partial miss on a model switch.
    (p) => assistant(p, 17, usage({ input: 30_000, cacheRead: 30_000, cacheWrite: 5_000 }), { model: "sonnet" }),
    (p) => compaction(p, 18, usage({ input: 90_000, output: 3_000 })),
    // After a compaction the next prompt is new content, not a miss.
    (p) => assistant(p, 19, usage({ input: 5_000, cacheWrite: 20_000 })),
    // Below the noise floor.
    (p) => assistant(p, 19, usage({ input: 900, cacheRead: 24_000 })),
  );
}

test("the ported scan finds the misses the SDK's cache-stats finds", () => {
  const entries = scenario();
  const ours = scanCacheMisses(entries, MODELS).misses;
  const theirs = sdkCacheStats.collectCacheMisses(entries, MODELS);
  const theirsById = new Map();
  for (const entry of entries) {
    if (entry.type === "message" && theirs.has(entry.message)) theirsById.set(entry.id, theirs.get(entry.message));
  }
  assert.deepEqual(ours, theirsById);
  assert.ok(ours.size >= 2);

  // The live path matches the SDK's detectCacheMiss on every assistant message.
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.type !== "message" || entry.message.role !== "assistant") continue;
    const before = entries.slice(0, i);
    const sdk = sdkCacheStats.detectCacheMiss(before, entry.message, MODELS);
    const live = collectLiveAssistantNotices(before, before, entry.message, MODELS).filter((n) => n.kind === "cache_miss");
    if (!sdk || (sdk.missedTokens < 20_000 && sdk.missedCost < 0.1)) assert.deepEqual(live, []);
    else assert.equal(live[0].missedTokens, sdk.missedTokens);
  }
});

test("collects the four notices onto the entries the chat shows", () => {
  const entries = scenario();
  const notices = collectTranscriptNotices(entries, MODELS);
  const [, first, second, , warm, idleMiss, , switchMiss, compact] = entries;

  assert.equal(notices.has(first.id), false);
  // Cache warming follows the assistant message whose tool result came before it.
  assert.deepEqual(notices.get(second.id), [{ kind: "cache_warm", cost: warm.usage.cost.total, note: "idle" }]);
  const [idle] = notices.get(idleMiss.id);
  assert.equal(idle.kind, "cache_miss");
  assert.equal(idle.idleMinutes, 12);
  assert.equal(idle.modelChanged, undefined);
  // 62k prompt tokens the warming had read, re-billed at the write price minus the read price.
  assert.equal(idle.missedTokens, 62_000);
  assert.ok(Math.abs(idle.missedCost - 62_000 * (18.75e-6 * 64_000 + 15e-6 * 200) / 64_200 + 62_000 * 1.5e-6) < 1e-9);
  assert.deepEqual(notices.get(switchMiss.id).map((n) => [n.kind, n.modelChanged]), [["cache_miss", true]]);
  assert.deepEqual(notices.get(compact.id), [{ kind: "summary_cost", source: "compaction", tokens: 93_000, cost: compact.usage.cost.total }]);
  assert.equal(notices.size, 4);
});

test("leaves out small misses, aborted replies and a miss priced without the model", () => {
  const entries = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, usage({ input: 100, cacheWrite: 30_000 })),
    // 15k missed, about $0.26: shown for its cost.
    (p) => assistant(p, 1, usage({ input: 100, cacheRead: 15_000, cacheWrite: 15_100 })),
    (p) => assistant(p, 2, usage({ input: 100, cacheWrite: 30_300 }), { stopReason: "aborted" }),
  );
  const notices = collectTranscriptNotices(entries, MODELS);
  assert.equal(notices.get(entries[2].id)?.[0].kind, "cache_miss");
  assert.equal(notices.has(entries[3].id), false);

  // A cheap provider: 1500 tokens missed at $1/M is below both thresholds.
  const cheap = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, { ...usage({ input: 100, cacheWrite: 3_000 }), cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0.003, total: 0.003 } }),
    (p) => assistant(p, 1, { ...usage({ input: 100, cacheRead: 1_500, cacheWrite: 1_500 }), cost: { input: 0, output: 0, cacheRead: 0.0001, cacheWrite: 0.0015, total: 0.0016 } }),
  );
  assert.equal(collectTranscriptNotices(cheap, MODELS).size, 0);
});

test("reasoning drops show only when more were dropped than for the response before", () => {
  const dropped = (count, reason) => ({
    diagnostics: [{
      type: "anthropic_input_transformations",
      details: { transformations: Array.from({ length: count }, () => ({ type: "thinking_dropped", ...(reason ? { reason } : {}) })) },
    }],
  });
  const u = usage({ input: 10 });
  const entries = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, u, dropped(2)),
    (p) => assistant(p, 0, u, dropped(2)),
    (p) => assistant(p, 0, u, dropped(3, "signature_invalid")),
  );
  const notices = collectTranscriptNotices(entries, MODELS);
  assert.deepEqual(notices.get(entries[1].id), [{ kind: "reasoning_dropped", provider: "anthropic", count: 2 }]);
  assert.equal(notices.has(entries[2].id), false);
  const three = { kind: "reasoning_dropped", provider: "anthropic", count: 3, reasons: ["signature_invalid"] };
  assert.deepEqual(notices.get(entries[3].id), [three]);

  // Live, the message may or may not be in the entries yet.
  const last = entries[3].message;
  assert.deepEqual(collectLiveAssistantNotices(entries.slice(0, 3), entries.slice(0, 3), last, MODELS), [three]);
  assert.deepEqual(collectLiveAssistantNotices(entries, entries, last, MODELS), [three]);
});

/** A live manager over `entries` as they are appended, counting its whole-history copies. */
function liveManager() {
  const manager = {
    entries: [],
    copies: 0,
    getEntries() { manager.copies++; return [...manager.entries]; },
    getEntryCount: () => manager.entries.length,
    getLeafEntry: () => manager.entries.at(-1),
    getEntry: (id) => manager.entries.find((entry) => entry.id === id),
  };
  return manager;
}

test("a live reply's notices are the full scan's, reading only what was appended since the last", () => {
  const dropped = (count) => ({
    diagnostics: [{ type: "anthropic_input_transformations", details: { transformations: Array.from({ length: count }, () => ({ type: "thinking_dropped" })) } }],
  });
  const entries = chain(
    ...scenario().map((entry) => () => entry),
    (p) => assistant(p, 20, usage({ input: 100, cacheRead: 24_000 }), dropped(1)),
    (p) => toolResult(p, 20),
    (p) => assistant(p, 21, usage({ input: 100, cacheRead: 24_000 }), dropped(2)),
  ).map((entry, index, all) => ({ ...entry, parentId: all[index - 1]?.id ?? null }));
  const manager = liveManager();
  let replies = 0;
  const kinds = new Set();
  for (const entry of entries) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      replies++;
      // pi announces the reply before it appends it.
      const expected = collectLiveAssistantNotices(manager.entries, manager.entries, entry.message, withSessionPrices(manager.entries, MODELS));
      assert.deepEqual(collectLiveSessionNotices(manager, entry.message, MODELS), expected);
      for (const notice of expected) kinds.add(notice.kind);
    }
    manager.entries.push(entry);
  }
  assert.ok(replies > 5);
  assert.deepEqual([...kinds].sort(), ["cache_miss", "reasoning_dropped"]);
  assert.equal(manager.copies, 1, "the history is read once, then only the appended entries");

  // Written already: the reply itself does not count as the request before it.
  const last = entries.at(-1).message;
  assert.deepEqual(
    collectLiveSessionNotices(manager, last, MODELS),
    collectLiveAssistantNotices(entries.slice(0, -1), entries.slice(0, -1), last, withSessionPrices(entries, MODELS)),
  );
});

test("OpenAI's dropped reasoning items are named with their reasons, and a provider switch shows again", () => {
  const openai = (types) => ({
    diagnostics: [{
      type: "openai_input_transformations",
      details: { transformations: types.map(([type, reason]) => ({ type, reason })) },
    }],
  });
  const anthropic = { diagnostics: [{ type: "anthropic_input_transformations", details: { transformations: [{ type: "thinking_dropped" }] } }] };
  const u = usage({ input: 10 });
  const entries = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, u, anthropic),
    // Fewer than Anthropic's previous count, but another provider's: shown.
    (p) => assistant(p, 0, u, openai([["reasoning", "prefix_mismatch"], ["reasoning", "prefix_mismatch"], ["reasoning", "expired"], ["other", "x"]])),
    (p) => assistant(p, 0, u, openai([["other", "x"]])),
  );
  const notices = collectTranscriptNotices(entries, MODELS);
  assert.deepEqual(notices.get(entries[1].id), [{ kind: "reasoning_dropped", provider: "anthropic", count: 1 }]);
  assert.deepEqual(notices.get(entries[2].id), [{ kind: "reasoning_dropped", provider: "openai", count: 3, reasons: ["prefix_mismatch", "expired"] }]);
  assert.equal(notices.has(entries[3].id), false);
});

test("a branch summary's cost follows it; one without a summary shows nothing", () => {
  const entries = chain(
    (p) => user(p, 0),
    (p) => ({ ...entryBase("branch_summary", p, 1), fromId: p, summary: "went elsewhere", usage: usage({ input: 4_000, output: 500 }) }),
    (p) => ({ ...entryBase("branch_summary", p, 2), fromId: p, summary: "", usage: usage({ input: 4_000 }) }),
  );
  const notices = collectTranscriptNotices(entries, MODELS);
  assert.deepEqual(notices.get(entries[1].id).map((n) => [n.kind, n.source, n.tokens]), [["summary_cost", "branch_summary", 4_500]]);
  assert.equal(notices.has(entries[2].id), false);
});

test("attaches notices to copies of the page's messages", () => {
  const messages = [{ role: "user", content: "a" }, { role: "assistant", content: [] }];
  const context = { messages, entryIds: ["u", "a"], hasMore: false };
  const notice = { kind: "reasoning_dropped", provider: "anthropic", count: 1 };
  const attached = attachTranscriptNotices(context, new Map([["a", [notice]], ["elsewhere", [notice]]]));
  assert.notEqual(attached.messages, messages);
  assert.equal(attached.messages[0], messages[0]);
  assert.deepEqual(getTranscriptNotices(attached.messages[1]), [notice]);
  assert.deepEqual(getTranscriptNotices(messages[1]), []);
  assert.equal(attachTranscriptNotices(context, undefined), context);
});

test("follows pi's notices settings: off by default, each key from the project file over the global one", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "pi-web-transcript-notices-project-"));
  const kinds = (notices) => [...notices.values()].flat().map((notice) => notice.kind).sort();
  try {
    const entries = scenario();
    const read = () => readSessionTranscriptNotices({ entries, cwd: project, models: MODELS });
    assert.equal(read(), undefined);

    // pi before 1.6.1: one switch for all four.
    await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ showCacheMissNotices: true }));
    assert.deepEqual(kinds(read()), ["cache_miss", "cache_miss", "cache_warm", "summary_cost"]);

    await mkdir(path.join(project, ".pi"));
    await writeFile(path.join(project, ".pi", "settings.json"), JSON.stringify({ notices: { cacheMisses: false } }));
    assert.deepEqual(kinds(read()), ["cache_warm", "summary_cost"]);

    await writeFile(path.join(project, ".pi", "settings.json"), JSON.stringify({ showCacheMissNotices: false }));
    assert.equal(read(), undefined);

    await rm(path.join(project, ".pi", "settings.json"));
    await writeFile(path.join(agentDir, "settings.json"), JSON.stringify({ notices: { compactionCosts: true } }));
    assert.deepEqual(kinds(read()), ["summary_cost"]);
  } finally {
    await rm(path.join(agentDir, "settings.json"), { force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test("reads the notices settings as pi's SettingsManager.getNotices()", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "pi-web-transcript-notices-project-"));
  const globalPath = path.join(agentDir, "settings.json");
  const projectPath = path.join(project, ".pi", "settings.json");
  await mkdir(path.join(project, ".pi"));
  const cases = [
    [{}, {}],
    [{ showCacheMissNotices: true }, {}],
    [{ showCacheMissNotices: true, notices: { cacheWarming: false } }, {}],
    [{ showCacheMissNotices: true }, { notices: { reasoningDrops: false } }],
    [{ notices: { cacheMisses: true, compactionCosts: true } }, { showCacheMissNotices: false }],
    [{ showCacheMissNotices: false }, { notices: { cacheWarming: true } }],
  ];
  try {
    for (const [globalSettings, projectSettings] of cases) {
      await writeFile(globalPath, JSON.stringify(globalSettings));
      await writeFile(projectPath, JSON.stringify(projectSettings));
      const theirs = SettingsManager.create(project, agentDir).getNotices();
      assert.deepEqual(readNoticeSettings(project, agentDir), theirs, JSON.stringify([globalSettings, projectSettings]));
    }
  } finally {
    await rm(globalPath, { force: true });
    await rm(project, { recursive: true, force: true });
  }
});

test("prices a total miss from the session's own cache reads, the same figure as the catalog's", () => {
  const entries = scenario();
  const withCatalog = collectTranscriptNotices(entries, MODELS);
  const fromSession = collectTranscriptNotices(entries, withSessionPrices(entries));
  assert.deepEqual(fromSession, withCatalog);
  // A runtime is asked only for a model the session never read a cache with.
  let asked = 0;
  collectTranscriptNotices(entries, withSessionPrices(entries, { getModel: () => { asked += 1; return undefined; } }));
  assert.equal(asked, 0);
});

test("cache warming shows only on the branch it was billed on", () => {
  const [u, a, warm] = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, usage({ input: 10 })),
    (p) => cacheWarm(p, 4, usage({ cacheRead: 5_000, output: 1 })),
  );
  const userA = user(warm.id, 5);
  const userB = user(a.id, 6);
  const entries = [u, a, warm, userA, userB];
  assert.equal(collectTranscriptNotices(entries, MODELS, { leafId: userA.id }).get(a.id)?.[0].kind, "cache_warm");
  assert.equal(collectTranscriptNotices(entries, MODELS, { leafId: userB.id }).has(a.id), false);
});

test("back-to-back cache warms with the same note are one line with their total", () => {
  const entries = chain(
    (p) => user(p, 0),
    (p) => assistant(p, 0, usage({ input: 10 })),
    (p) => cacheWarm(p, 4, usage({ cacheRead: 5_000, output: 1 })),
    (p) => cacheWarm(p, 8, usage({ cacheRead: 5_000, output: 1 })),
    (p) => cacheWarm(p, 12, usage({ cacheRead: 5_000, output: 1 }), "extension override"),
    (p) => cacheWarm(p, 16, usage({ cacheRead: 5_000, output: 1 }), "extension override"),
  );
  const [, a, w1, w2, w3, w4] = entries;
  const lines = collectTranscriptNotices(entries, MODELS).get(a.id);
  assert.deepEqual(lines.map((n) => n.note), [undefined, "extension override"]);
  assert.ok(Math.abs(lines[0].cost - (w1.usage.cost.total + w2.usage.cost.total)) < 1e-12);
  assert.ok(Math.abs(lines[1].cost - (w3.usage.cost.total + w4.usage.cost.total)) < 1e-12);

  // Warms on two branches from the same message stay apart.
  const sibling = cacheWarm(a.id, 5, usage({ cacheRead: 5_000, output: 1 }));
  assert.equal(collectTranscriptNotices([entries[0], a, w1, sibling], MODELS).get(a.id).length, 2);
});

test("reads the setting without pi's file lock, and again once the file changes", async () => {
  const project = await mkdtemp(path.join(os.tmpdir(), "pi-web-transcript-notices-project-"));
  try {
    await mkdir(path.join(project, ".pi"));
    const projectSettings = path.join(project, ".pi", "settings.json");
    await writeFile(projectSettings, "\uFEFF" + JSON.stringify({ notices: { cacheMisses: true } }));
    assert.equal(readNoticeSettings(project).cacheMisses, true);
    assert.deepEqual(await readdir(path.join(project, ".pi")), ["settings.json"]);
    await writeFile(projectSettings, JSON.stringify({ notices: { cacheMisses: false }, other: 1 }));
    assert.equal(readNoticeSettings(project).cacheMisses, false);
    // A file pi cannot parse is skipped, as pi skips it.
    await writeFile(projectSettings, "{");
    assert.equal(readNoticeSettings(project).cacheMisses, false);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("client helpers format as the TUI and add up a fold's misses", () => {
  for (const count of [0, 999, 1_000, 8_499, 9_999, 10_000, 85_312, 999_999, 1_000_000, 1_250_000, 12_000_000]) {
    assert.equal(formatNoticeTokens(count), sdkFooter.formatTokens(count));
  }
  assert.equal(formatCacheWarmCost(0.0123), "$0.0123");
  assert.equal(formatCacheWarmCost(0.5), "$0.500");
  assert.equal(formatCacheWarmCost(0.000123), "$0.000123");

  const miss = (missedTokens, missedCost) => ({ transcriptNotices: [{ kind: "cache_miss", missedTokens, missedCost }] });
  assert.equal(summarizeCacheMisses([{ role: "user" }]), undefined);
  assert.deepEqual(
    summarizeCacheMisses([miss(60_000, 0.4), { transcriptNotices: [{ kind: "reasoning_dropped", provider: "openai", count: 1 }] }, miss(25_000, 0.02)]),
    { count: 2, missedTokens: 85_000, missedCost: 0.42000000000000004 },
  );
});
