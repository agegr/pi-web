import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const PATCH = `--- a/components/ChatInput.tsx
+++ b/components/ChatInput.tsx
@@ -10,7 +10,7 @@
 function useDraft() {
-  const [draft, setDraft] = useState("");
+  const [draft, setDraft] = useState("x");
   return { draft, setDraft };
 }`;

function toHtml(markdown, props = null) {
  // The split view reads labels through i18n, so it needs the provider around it.
  return renderToStaticMarkup(
    React.createElement(I18nProvider, null, React.createElement(MarkdownBody, props, markdown)),
  );
}

function splitGrid(html) {
  // The side-by-side layout is a two-column grid; both sides come from SplitFilesView.
  return /grid-template-columns:minmax\(0, 1fr\) minmax\(0, 1fr\)/.test(html);
}

test("a diff fence renders as the two-column view used by tool results", () => {
  const html = toHtml("```diff\n" + PATCH + "\n```");

  assert.ok(splitGrid(html), "expected the two-column grid");
  // Added line: green background and a + marker; removed: red and a -.
  assert.ok(html.includes("var(--diff-added-bg)"), "the added line has no green background");
  assert.ok(html.includes("var(--diff-removed-bg)"), "the removed line has no red background");
  assert.ok(html.includes(">10<") || html.includes(">11<"), "no line numbers");
  // react-markdown escapes the markup inside the cell, so match the escaped form.
  assert.ok(html.replace(/<[^>]*>/g, "").includes("useState(&quot;x&quot;)"), "the added line's text is missing");
  // One removed line replaced by one added line: the added word is marked, nothing else.
  assert.ok(html.includes('useState(&quot;<span class="diff-word-added">x</span>&quot;)'), "the changed word is not marked");
  assert.ok(!html.includes("diff-word-removed"), "nothing was removed inside the line");
});

test("a one-file diff fence names the file above both columns", () => {
  const html = toHtml("```diff\n" + PATCH + "\n```");

  // No tool header names the file in a reply, so the --- / +++ paths show,
  // without git's a/ and b/ prefixes.
  assert.equal(html.split('title="components/ChatInput.tsx"').length - 1, 2, "the path should name both columns");
  assert.ok(!html.includes("a/components/"), "git's a/ prefix should be dropped");
  assert.ok(!html.includes("b/components/"), "git's b/ prefix should be dropped");
});

test("a diff fence without --- / +++ lines shows no path header", () => {
  const hunkOnly = PATCH.split("\n").slice(2).join("\n");
  const html = toHtml("```diff\n" + hunkOnly + "\n```");

  assert.ok(splitGrid(html), "expected the two-column grid");
  assert.ok(!html.includes("ChatInput.tsx"), "no paths, no header");
  assert.ok(!html.includes('title="Before"'), "no paths, no header");
});

test("a new file's /dev/null side is labeled, not shown as a path", () => {
  const html = toHtml("```diff\n--- /dev/null\n+++ b/notes.md\n@@ -0,0 +1 @@\n+hello\n```");

  assert.ok(html.includes('title="New file"'), "the added side should be labelled New file");
  assert.ok(html.includes('title="notes.md"'), "the added file's path is missing");
  assert.ok(!html.includes("/dev/null"), "/dev/null shown as a path");
});

test("a deleted file's /dev/null side is labeled, not shown as a path", () => {
  const html = toHtml("```diff\n--- a/notes.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-hello\n```");

  assert.ok(html.includes('title="notes.md"'), "the deleted file's path is missing");
  assert.ok(html.includes('title="Deleted file"'), "the deleted side should be labelled Deleted file");
  assert.ok(!html.includes("/dev/null"), "/dev/null shown as a path");
});

test("a patch fence renders the same way", () => {
  const html = toHtml("```patch\n" + PATCH + "\n```");

  assert.ok(splitGrid(html), "expected the two-column grid");
});

test("prose tagged as diff stays a plain code block", () => {
  const html = toHtml("```diff\njust some text about git\n```");

  assert.ok(!splitGrid(html), "prose tagged as diff must not become a split view");
  assert.ok(html.includes("just some text about git"), "the text must stay");
});

test("an ordinary code fence is untouched", () => {
  const html = toHtml("```ts\nconst a = 1;\n```");

  assert.ok(!splitGrid(html), "an ordinary fence must not become a split view");
  // CodeBlock highlights per token, so check the frame and the language label.
  assert.ok(html.includes("markdown-code-block"), "an ordinary fence stays a code block");
  assert.ok(html.includes("markdown-code-lang"), "an ordinary fence keeps its language label");
});

test("inline code is never treated as a patch", () => {
  const html = toHtml("a line with `--- a` and `+++ b` in it");

  assert.ok(!splitGrid(html), "inline code must not become a split view");
});

test("a diff fence still streaming stays a code block until its closing line arrives", () => {
  const open = toHtml("```diff\n" + PATCH, { isStreaming: true });
  assert.ok(!splitGrid(open), "an open fence must not switch to the patch view");
  assert.ok(open.includes("markdown-code-block"), "an open fence stays a code block");

  const closed = toHtml("```diff\n" + PATCH + "\n```", { isStreaming: true });
  assert.ok(splitGrid(closed), "a closed fence shows the patch view while the reply streams");
});

test("a diff fence inside a streaming block with text waits for the reply to finish", () => {
  // Not a fence alone, so nothing says it is closed until the message is done.
  const markdown = "Here is the fix:\n```diff\n" + PATCH + "\n```";
  assert.ok(!splitGrid(toHtml(markdown, { isStreaming: true })));
  assert.ok(splitGrid(toHtml(markdown)));
});

test("a diff fence drawn as a patch keeps its language label and a Copy button", () => {
  const html = toHtml("```diff\n" + PATCH + "\n```");
  assert.ok(splitGrid(html));
  assert.ok(html.includes("markdown-code-block"), "the fence keeps a code block's frame");
  assert.match(html, /class="markdown-code-lang">diff</);
  assert.match(html, /class="markdown-code-action">Copy</);
});
