import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const {
  MAX_SESSION_REFERENCES,
  canAddSessionReference,
  referenceTitle,
  sessionReferenceToken,
  sessionReferenceTokens,
  withSessionReferences,
} = await jiti.import("./session-reference-target.ts");
const { SESSION_REFERENCE_TOKEN_RE, findSessionReferences } = await jiti.import("./session-reference.ts");

const UUID = "01a1d03f-83b1-7311-b88e-4fa7a73ace2f";

test("an unnamed session's multi-line first message still makes one expandable token", () => {
  const target = { id: UUID, title: "看得到吗\n\n#你好啊\r\n  第二行 " };
  assert.equal(referenceTitle(target), "看得到吗 #你好啊 第二行");
  const token = sessionReferenceToken(target);
  assert.equal(token, `[看得到吗 #你好啊 第二行](#session:${UUID})`);
  assert.deepEqual([...token.matchAll(SESSION_REFERENCE_TOKEN_RE)].map((match) => match[2]), [UUID]);
});

test("a reference becomes the token the server expands", () => {
  assert.equal(
    sessionReferenceToken({ id: UUID, title: "修复登录" }),
    `[修复登录](#session:${UUID})`,
  );
});

test("brackets in the title never break the token", () => {
  const token = sessionReferenceToken({ id: UUID, title: "[草稿] 修复" });
  assert.equal(token, `[ 草稿  修复](#session:${UUID})`);
});

test("backticks in the title never put a token inside a code span", () => {
  // An unnamed session's title is its first message, cut at 500 characters, so
  // it can hold an odd backtick. Paired with the next title's, or with one in
  // the user's text, it opened an inline code span over the next token, which
  // the server then left unexpanded.
  const first = { id: UUID, title: "why does `npm run dev fail" };
  const second = { id: "01a1d03f-83b1-7311-b88e-4fa7a73ace30", title: "the ` key" };
  for (const [text, targets] of [["compare", [first, second]], ["what does ` do?", [first]]]) {
    const references = findSessionReferences(withSessionReferences(text, targets));
    assert.deepEqual(references.map((reference) => [reference.id, reference.protected]), targets.map((target) => [target.id, false]));
  }
  assert.equal(sessionReferenceToken(first), `[why does  npm run dev fail](#session:${UUID})`);
});

test("a session without a title uses the start of its id", () => {
  assert.equal(referenceTitle({ id: UUID, title: "  " }), UUID.slice(0, 8));
});

test("the message carries the user's text first, then the tokens", () => {
  const targets = [{ id: UUID, title: "甲" }, { id: "01a1d03f-83b1-7311-b88e-4fa7a73ace30", title: "乙" }];
  assert.equal(
    withSessionReferences("帮我看下这段\n", targets),
    `帮我看下这段\n\n[甲](#session:${UUID})\n[乙](#session:01a1d03f-83b1-7311-b88e-4fa7a73ace30)`,
  );
  // Only references: no leading blank line.
  assert.equal(withSessionReferences("", targets.slice(0, 1)), `[甲](#session:${UUID})`);
  // No references: the text is untouched, trailing newline included.
  assert.equal(withSessionReferences("原样\n", []), "原样\n");
});

test("a bare slash command takes the tokens as its arguments", () => {
  const targets = [{ id: UUID, title: "甲" }];
  // pi reads the command name up to the first space; a blank line would run
  // the name into the quoted block.
  assert.equal(withSessionReferences("/skill:docx\n", targets), `/skill:docx [甲](#session:${UUID})`);
  assert.equal(withSessionReferences("/skill:docx 写文档", targets), `/skill:docx 写文档\n\n[甲](#session:${UUID})`);
});

test("the same session joins once, and the list has a cap", () => {
  assert.equal(canAddSessionReference([], UUID), true);
  assert.equal(canAddSessionReference([{ id: UUID, title: "甲" }], UUID), false);
  const full = Array.from({ length: MAX_SESSION_REFERENCES }, (_, index) => ({ id: `id-${index}`, title: `t${index}` }));
  assert.equal(canAddSessionReference(full, "another"), false);
});

test("every reference is one token per line", () => {
  assert.equal(
    sessionReferenceTokens([{ id: UUID, title: "甲" }, { id: UUID, title: "乙" }]),
    `[甲](#session:${UUID})\n[乙](#session:${UUID})`,
  );
});