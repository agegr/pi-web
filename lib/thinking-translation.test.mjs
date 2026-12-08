import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { advanceThinkingPlan, renderThinkingTranslation, THINKING_TRANSLATION_SOURCE_LIMIT } from "./thinking-translation.ts";

const plan = (previous, source, finished = true, identity = "session:entry:0") => advanceThinkingPlan(previous, identity, source, finished);
const requests = (state) => state.segments.map(segment => segment.text);

test("a long pause does not finalize a streaming tail; append never resends the committed prefix", async () => {
  const first = "First English line.\nAn incomplete";
  const prior = plan(null, first, false);
  assert.deepEqual(requests(prior), ["First English line."]);
  await delay(820);
  assert.equal(plan(prior, first, false), prior);
  const appended = `${first} English line.\nOne more thought`;
  const running = plan(prior, appended, false);
  assert.equal(running.segments[0], prior.segments[0]);
  assert.deepEqual(requests(running).slice(prior.segments.length), ["An incomplete English line."]);
  const final = plan(running, appended);
  assert.equal(final.segments[1], running.segments[1]);
  assert.deepEqual(requests(final).slice(running.segments.length), ["One more thought"]);
  assert.equal(renderThinkingTranslation(appended, final.segments, ["第一行", "第二行"]), "第一行\n第二行\nOne more thought");
});

test("replacement, truncation and identity change invalidate the prior source epoch", () => {
  const first = plan(null, "Shared complete line.\nOriginal trailing words.", false);
  for (const replaced of [
    plan(first, "Shared complete line.\nReplaced trailing words.", false),
    plan(first, "Shared complete line.\n", false),
    plan(first, first.prefix, false, "session:other-entry:0"),
    plan(first, first.prefix, false, "other-session:entry:0"),
    plan(first, first.prefix, false, "session:entry:1"),
  ]) {
    assert.notEqual(replaced.epoch, first.epoch);
    assert.notEqual(replaced.segments[0], first.segments[0]);
  }
});

test("leaves Chinese, fenced and inline code, URLs, paths and commands byte-for-byte", () => {
  const source = [
    "这是主要用中文写的一段说明，保留原文，只夹着 some English", "~~~sh", "echo unmodified shell", "~~~", "```", "literal words here", "```",
    "    indented code stays", "const result = call(1);", "git status --short", "X=123 some command", "node app.mjs",
    'Please open `call(a+b)` or examine https://foo.example/path?q=1&b=2 and later check C:\\tmp\\index.ts then inspect src/index.js and review "a folder/docs.md".',
    "This has `a multi-line", "code span` and prose afterwards.",
  ].join("\r\n");
  const state = plan(null, source);
  assert.deepEqual(requests(state), ["Please open", "or examine", "and later check", "then inspect", "and review", "and prose afterwards."]);
  const rendered = renderThinkingTranslation(source, state.segments, requests(state).map(() => "译文"));
  for (const kept of ["这是主要用中文写的一段说明，保留原文，只夹着 some English", "~~~sh\r\necho unmodified shell\r\n~~~", "```\r\nliteral words here\r\n```", "    indented code stays", "const result = call(1);", "git status --short", "X=123 some command", "node app.mjs", "`call(a+b)`", "https://foo.example/path?q=1&b=2", "C:\\tmp\\index.ts", "src/index.js", '"a folder/docs.md".', "This has `a multi-line\r\ncode span` "]) {
    assert.ok(rendered.includes(kept), kept);
  }
});

test("CRLF tilde fences and bare service commands are never sent and retain exact offsets", () => {
  const protectedText = "~~~\r\nplain sample words\r\n~~~\r\nsystemctl restart sshd\r\njournalctl -u sshd\r\n";
  const initial = plan(null, "A line before the fence.\r\n~~~\r\nplain sample words\r\n", false);
  assert.deepEqual(requests(initial), ["A line before the fence."]);
  const source = `A line before the fence.\r\n${protectedText}A line after the commands.\r\n`;
  const state = plan(initial, source, false);
  assert.deepEqual(requests(state), ["A line before the fence.", "A line after the commands."]);
  assert.equal(state.segments[1].start, source.indexOf("A line after the commands."));
  assert.equal(renderThinkingTranslation(source, state.segments, ["前面的句子", "后面的句子"]),
    `前面的句子\r\n${protectedText}后面的句子\r\n`);
});

test("partially translated prose keeps every untouched code, path and whitespace byte in place", () => {
  const source = "  Please verify  `call(a, b)`  and compare ./src/index.ts  before shipping.  \r\n\r\n"
    + "\tgit status --short \r\nReview the archive at C:\\tmp\\log.txt   and keep this note.  \r\n";
  const state = plan(null, source);
  assert.deepEqual(requests(state), ["Please verify", "and compare", "before shipping.", "Review the archive at", "and keep this note."]);
  assert.equal(renderThinkingTranslation(source, state.segments, ["请核对", "再比较"]),
    "  请核对  `call(a, b)`  再比较 ./src/index.ts  before shipping.  \r\n\r\n"
    + "\tgit status --short \r\nReview the archive at C:\\tmp\\log.txt   and keep this note.  \r\n");
});

test("large/emoji input preserves bounded UTF-16 ranges and an untouched remainder", () => {
  const line = "One emoji 🚀 near each boundary. ".repeat(200);
  const source = `${line}\n`.repeat(20) + "final unprocessed tail 🚀";
  const state = plan(null, source);
  assert.ok(state.segments.some(segment => segment.text.includes("🚀")));
  assert.ok(state.prefix.length <= THINKING_TRANSLATION_SOURCE_LIMIT);
  assert.ok(state.segments.every(({ start, end, text }, index) =>
    start >= (state.segments[index - 1]?.end ?? 0) && end <= THINKING_TRANSLATION_SOURCE_LIMIT
    && source.slice(start, end) === text && [...text].length <= 2_000 && !/\p{Surrogate}/u.test(text)));
  assert.ok(renderThinkingTranslation(source, state.segments, requests(state).map(() => "译")).endsWith(source.slice(state.offset)));
  const edge = "x".repeat(THINKING_TRANSLATION_SOURCE_LIMIT - 1) + "🚀 last words.";
  assert.equal(plan(null, edge).prefix.length, THINKING_TRANSLATION_SOURCE_LIMIT - 1);
  assert.deepEqual(requests(plan(null, edge)), []);
});

test("the collapsed opening reuses the expanded plan's first segment without a second request", async () => {
  const { openingThinkingSegment, thinkingOpeningPreview } = await import("./thinking-translation.ts");
  const source = "Let me inspect this. Then check the rest.\nSecond paragraph stays.";
  const state = plan(null, source);
  const opening = openingThinkingSegment(source, true);
  // The first sentence is within the expanded plan's first segment (the whole line), so
  // expansion reuses that single success and never splits or resends it.
  assert.equal(opening.start, 0);
  assert.equal(opening.end, 20);
  assert.equal(state.segments[0].start, opening.start);
  assert.ok(opening.end <= state.segments[0].end, JSON.stringify(state.segments));
  assert.deepEqual(plan(state, source).segments[0], state.segments[0]);
  assert.equal(thinkingOpeningPreview(source, state.segments, ["让我检查一下。"]), "让我检查一下。");
  // With no success yet, the header keeps the original opening sentence.
  assert.equal(thinkingOpeningPreview(source, state.segments, []), "Let me inspect this.");
  assert.doesNotMatch(thinkingOpeningPreview(source, state.segments, ["译一段", "译第二段"]), /译第二段/);
  assert.equal(thinkingOpeningPreview(source, state.segments, ["让我检查一下。整个第一行。"]), "让我检查一下。整个第一行。");
  // A sentence finished in the still-streaming last line is a natural boundary; a bare line is not.
  assert.equal(openingThinkingSegment("Let me inspect this. Then more", false)?.end, 20);
  assert.equal(openingThinkingSegment("Let me inspect this", false), null);
  assert.equal(openingThinkingSegment("A line ends here\nand continues", false)?.end, 16);
  // Deferred/fenced openings skip code and land on the first prose line.
  const fenced = "```\ncode words\n```\nPlain opening. Later";
  assert.equal(openingThinkingSegment(fenced, true)?.start, fenced.indexOf("Plain opening."));
});

test("streaming opening never cuts inside code, URLs or an unfinished protected span", () => {
  for (const first of ["Use `foo. bar()` in order. Then rest", "Read https://example.test/path. Then rest", "~~~\nA code sentence. Then rest", "Use `foo. bar"]) {
    const pending = plan(null, first, false);
    assert.deepEqual(requests(pending), [], first);
    const complete = first.startsWith("~~~") ? first + "\n~~~\nPlain text follows." : first + (first.endsWith("bar") ? "()` in order.\n" : "\n");
    const result = plan(pending, complete, true);
    assert.ok(requests(result).every(text => !text.includes("foo.") && !text.includes("bar()") && !text.includes("https://") && !text.includes("A code sentence")));
    assert.equal(renderThinkingTranslation(complete, result.segments, []), complete);
  }
});


test("English-dominant mixed prose translates while Chinese prose and protected syntax remain original", async () => {
  const { isThinkingProse, thinkingOpeningPreview } = await import("./thinking-translation.ts");
  const source = "The sample starts with a plain English sentence. The next sentence mentions the label 样例 in its text. The remaining sentences describe the order of the sample cards. Short, simple.";
  assert.equal(isThinkingProse(source), true);
  assert.equal(isThinkingProse("中文 ab cd"), false);
  assert.equal(isThinkingProse("中文 ab cde"), true);
  assert.equal(isThinkingProse("Consider café with 样例 later."), true);
  const first = plan(null, source, false);
  const complete = plan(first, source, true);
  assert.equal(complete.segments[0], first.segments[0]);
  assert.deepEqual(requests(complete), ["The sample starts with a plain English sentence.", "The next sentence mentions the label 样例 in its text. The remaining sentences describe the order of the sample cards. Short, simple."]);
  assert.equal(renderThinkingTranslation(source, complete.segments, ["第一句", "后续译文"]), "第一句 后续译文");
  assert.equal(thinkingOpeningPreview(source, complete.segments, ["第一句", "后续译文"]), "第一句");
  assert.equal(renderThinkingTranslation(source, complete.segments, []), source);
  for (const text of ["这是主要用中文写的一段说明，保留原文，只夹着 some English", "中文中文 ab cd", "git commit -m 样例", "const name = '样例';", "See https://example.test/样例 now", "Read ./样例/file.ts now"]) assert.equal(isThinkingProse(text), false, text);
  const protectedSource = "~~~\r\nEnglish words with 样例 in code\r\n~~~\r\ngit commit -m 样例\r\nUse `样例.call()` and review ./样例/file.ts before proceeding.";
  const safe = plan(null, protectedSource);
  assert.deepEqual(requests(safe), ["and review", "before proceeding."]);
  const output = renderThinkingTranslation(protectedSource, safe.segments, requests(safe).map(() => "译文"));
  for (const literal of ["English words with 样例 in code", "git commit -m 样例", "`样例.call()`", "./样例/file.ts"]) assert.ok(output.includes(literal), literal);
});

test('out-of-order sparse successes preserve missing source and render by original offset', () => {
  const source = 'First original thought.\nSecond original thought.\nThird original thought.';
  const plan = advanceThinkingPlan(null, 'sparse', source, true);
  const values = [];
  values[2] = '第三段';
  assert.equal(renderThinkingTranslation(source, plan.segments, values), 'First original thought.\nSecond original thought.\n第三段');
  values[0] = '第一段';
  assert.equal(renderThinkingTranslation(source, plan.segments, values), '第一段\nSecond original thought.\n第三段');
  values[1] = '第二段';
  assert.equal(renderThinkingTranslation(source, plan.segments, values), '第一段\n第二段\n第三段');
});
