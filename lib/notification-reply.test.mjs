import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { MAX_NOTIFICATION_BODY_CHARS, notificationText, runNotice } = await createJiti(import.meta.url).import("./notification-reply.ts");

const text = (value) => ({ type: "text", text: value });
const reply = (content, stopReason = "stop") => ({ role: "assistant", content, stopReason });

test("the beginning of a reply reads on one line, past a short first one", () => {
  assert.equal(notificationText("已优化：\n\n### 飞行卡顿\n- 移除动态模糊\n- **3、2、1** 改为 `transform` 动画\n"), "已优化： 飞行卡顿 • 移除动态模糊 • 3、2、1 改为 transform 动画");
  assert.equal(notificationText("1. First\n2. Second"), "1. First 2. Second");
  assert.equal(notificationText("  \n\n"), "");
});

test("Markdown's marks go, what they mark stays", () => {
  for (const [markdown, plain] of [
    ["**已写入 `a.md`**，_顺便_改了 *两处*", "已写入 a.md，顺便改了 两处"],
    ["See [the `run` docs](https://x.dev/a) and <https://x.dev>, ![shot](a.png)", "See the run docs and https://x.dev, shot"],
    ["~~old~~ __new__ ***both***", "old new both"],
    ["> quoted\n> > twice", "quoted twice"],
    ["Done:\n```sh\nnpm test\n```\nAll pass.", "Done: npm test All pass."],
    ["Title\n=====\ntext\n\n---\n\nmore", "Title text more"],
    ["| File | Lines |\n|---|:-:|\n| a.ts | 3 |", "File Lines a.ts 3"],
  ]) assert.equal(notificationText(markdown), plain);
});

test("characters that only look like marks stay", () => {
  for (const plain of ["2 * 3 * 4 = 24", "a snake_case_name and a*b*c", "issue #12 | C# -> D", "x_1 and y_2"]) assert.equal(notificationText(plain), plain);
  assert.equal(notificationText("`__init__` in `**/*.ts`, \\*literal\\*"), "__init__ in **/*.ts, *literal*");
});

test("a long reply is cut to a notification's length, never through an emoji, and quickly", () => {
  const cut = notificationText(`${"字".repeat(MAX_NOTIFICATION_BODY_CHARS - 2)}🚀🚀`);
  assert.equal(cut, `${"字".repeat(MAX_NOTIFICATION_BODY_CHARS - 2)}…`);
  const started = performance.now();
  for (const mark of ["*", "_", "`", "[", "**a ", "|-", "- ", "~~a", "> "]) {
    assert.ok(notificationText(mark.repeat(500_000)).length <= MAX_NOTIFICATION_BODY_CHARS);
  }
  assert.ok(performance.now() - started < 1_000);
});

test("a run's notice is its last answer, an error only that it failed", () => {
  assert.deepEqual(runNotice(reply([{ type: "thinking", thinking: "hm" }, text("Fixed it.")])), { reply: "Fixed it." });
  assert.deepEqual(runNotice(reply([text("half a rep")], "error")), { failed: true });
  // A tool that ends the run: what was said before the call is no result.
  assert.deepEqual(runNotice(reply([text("Let me ask."), { type: "toolCall", id: "1", name: "ask" }], "toolUse")), {});
  for (const none of [undefined, null, reply([]), { role: "user", content: "hello" }]) assert.deepEqual(runNotice(none), {});
});
