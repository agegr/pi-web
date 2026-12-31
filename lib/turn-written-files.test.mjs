import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { extractTurnWrittenFiles } = await jiti.import("./turn-written-files.ts");

function toolCall(toolCallId, toolName, input) {
  return { type: "toolCall", toolCallId, toolName, input };
}

function okResult(toolCallId) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "ok" }] };
}

function errorResult(toolCallId) {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text: "boom" }], isError: true };
}

function results(...entries) {
  return new Map(entries.map((r) => [r.toolCallId, r]));
}

function paths(content, toolResults, cwd) {
  return extractTurnWrittenFiles(content, toolResults, cwd).map((f) => f.filePath);
}

test("extracts a file from a successful write tool call", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/out/report.html"]);
});

test("extracts a file from a successful edit tool call using input.path", () => {
  const content = [toolCall("1", "edit", { path: "/abs/src/a.ts" })];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/src/a.ts"]);
});

test("accepts namespaced write/edit tool names from MCP servers", () => {
  const content = [
    toolCall("1", "write_file", { file_path: "/abs/a.txt" }),
    toolCall("2", "fs.edit", { file_path: "/abs/b.txt" }),
    toolCall("3", "str_replace_editor", { file_path: "/abs/c.txt" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2"), okResult("3"))),
    ["/abs/a.txt", "/abs/b.txt", "/abs/c.txt"],
  );
});

test("a path under ~ is the home folder's, as pi's tools write it", () => {
  const content = [toolCall("1", "write", { path: "~/repo/notes.md" })];
  const written = (cwd) => paths(content, results(okResult("1")), cwd);
  assert.deepEqual(written("/home/alex/repo"), ["/home/alex/repo/notes.md"]);
  assert.deepEqual(written("/Users/alex"), ["/Users/alex/repo/notes.md"]);
  assert.deepEqual(written("/root/work"), ["/root/repo/notes.md"]);
  assert.deepEqual(written("C:\\Users\\alex\\work"), ["C:/Users/alex/repo/notes.md"]);
  assert.deepEqual(paths([toolCall("1", "write", { path: "~\\repo\\notes.md" })], results(okResult("1")), "C:\\Users\\alex\\work"), ["C:/Users/alex/repo/notes.md"]);
  // The home folder is not known from here, and /srv/app/~ is not it.
  assert.deepEqual(written("/srv/app"), []);
  assert.deepEqual(written("D:\\work\\app"), []);
  // One file, written once by each spelling.
  const twice = [...content, toolCall("2", "edit", { path: "notes.md" })];
  assert.deepEqual(paths(twice, results(okResult("1"), okResult("2")), "/home/alex/repo"), ["/home/alex/repo/notes.md"]);
  // Only a leading ~ of its own is the home folder.
  assert.deepEqual(paths([toolCall("1", "write", { path: "~draft.md" })], results(okResult("1")), "/home/alex"), ["/home/alex/~draft.md"]);
});

test("skips a tool call whose result errored", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results(errorResult("1"))), []);
});

test("skips a tool call whose result has not arrived (streaming)", () => {
  const content = [toolCall("1", "write", { file_path: "/abs/out/report.html" })];
  assert.deepEqual(paths(content, results()), []);
  assert.deepEqual(paths(content, undefined), []);
});

test("deduplicates the same file written then edited", () => {
  const content = [
    toolCall("1", "write", { file_path: "/abs/out/report.html" }),
    toolCall("2", "edit", { path: "/abs/out/report.html" }),
  ];
  assert.deepEqual(paths(content, results(okResult("1"), okResult("2"))), ["/abs/out/report.html"]);
});

test("resolves a relative path against cwd", () => {
  const content = [toolCall("1", "write", { file_path: "out/report.html" })];
  assert.deepEqual(paths(content, results(okResult("1")), "/abs"), ["/abs/out/report.html"]);
});

test("resolves extensionless and dot-prefixed filenames against cwd", () => {
  const content = [
    toolCall("1", "write", { path: "LICENSE" }),
    toolCall("2", "write", { path: ".env" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2")), "/repo"),
    ["/repo/LICENSE", "/repo/.env"],
  );
});

test("preserves path characters that have special meaning in hrefs", () => {
  const content = [
    toolCall("1", "write", { path: "release#1.md" }),
    toolCall("2", "write", { path: "query?.json" }),
    toolCall("3", "write", { path: "report.md:42" }),
  ];
  assert.deepEqual(
    paths(content, results(okResult("1"), okResult("2"), okResult("3")), "/repo"),
    ["/repo/release#1.md", "/repo/query?.json", "/repo/report.md:42"],
  );
});

test("normalizes Windows-relative tool paths against a Windows cwd", () => {
  const content = [toolCall("1", "write", { path: "src\\report.html" })];
  assert.deepEqual(
    paths(content, results(okResult("1")), "C:\\repo"),
    ["C:/repo/src/report.html"],
  );
});

test("skips non-writing tools like read and bash", () => {
  const content = [
    toolCall("1", "read", { file_path: "/abs/a.ts" }),
    toolCall("2", "bash", { command: "echo hi > /abs/a.txt" }),
  ];
  assert.deepEqual(paths(content, results(okResult("1"), okResult("2"))), []);
});

test("ignores paths that only appear in the reply text", () => {
  // A path the assistant merely writes in prose is not evidence of a write.
  const content = [
    { type: "text", text: "I saved the report to /abs/out/report.html for you." },
  ];
  assert.deepEqual(paths(content, results()), []);
});

test("lists only the file actually written, not others named in the text", () => {
  const content = [
    toolCall("1", "write", { file_path: "/abs/out/real.html" }),
    { type: "text", text: "See also /abs/out/imagined.html and /etc/passwd" },
  ];
  assert.deepEqual(paths(content, results(okResult("1"))), ["/abs/out/real.html"]);
});

test("skips a write call missing both file_path and path", () => {
  const content = [toolCall("1", "write", { content: "hi" })];
  assert.deepEqual(paths(content, results(okResult("1"))), []);
});

test("returns an empty array for an empty or text-only turn", () => {
  assert.deepEqual(paths([], results()), []);
  assert.deepEqual(paths([{ type: "text", text: "hi" }], results()), []);
});

function applyPatchCall(toolCallId, input) {
  return toolCall(toolCallId, "apply_patch", { input });
}

function applyPatchResult(toolCallId, details, text = "ok") {
  return { role: "toolResult", toolCallId, content: [{ type: "text", text }], details };
}

const MULTI_FILE_PATCH = [
  "*** Begin Patch",
  "*** Add File: src/a.ts",
  "+hello",
  "*** Update File: old.ts",
  "*** Move to: renamed.ts",
  "-x",
  "+y",
  "*** Delete File: gone.ts",
  "*** End Patch",
].join("\n");

test("apply_patch uses appliedFiles and drops deletes", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const result = applyPatchResult("1", {
    result: { appliedFiles: ["src/a.ts", "renamed.ts", "gone.ts"], failures: [] },
    preview: {
      files: [
        { filePath: "src/a.ts", operation: "add", diff: "+  1 hello" },
        { filePath: "old.ts", movePath: "renamed.ts", operation: "update", diff: "+  1 y" },
        { filePath: "gone.ts", operation: "delete", diff: "-  1 bye" },
      ],
    },
  });
  assert.deepEqual(paths(content, results(result), "/repo"), ["/repo/src/a.ts", "/repo/renamed.ts"]);
});

test("apply_patch returned failures write nothing unless some files applied", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const failed = applyPatchResult("1", {
    result: { appliedFiles: [], failures: [{ filePath: "src/a.ts", message: "boom" }] },
  }, "apply_patch failed.");
  assert.deepEqual(paths(content, results(failed), "/repo"), []);

  const partial = applyPatchResult("1", {
    result: { appliedFiles: ["src/a.ts"], failures: [{ filePath: "old.ts", message: "miss" }] },
    preview: { files: [{ filePath: "src/a.ts", operation: "add", diff: "+  1 hello" }] },
  }, "apply_patch partially failed.");
  assert.deepEqual(paths(content, results(partial), "/repo"), ["/repo/src/a.ts"]);
});

test("apply_patch falls back to preview newPath and ignores planned deletes", () => {
  const content = [applyPatchCall("1", MULTI_FILE_PATCH)];
  const result = applyPatchResult("1", {
    preview: {
      files: [
        { filePath: "src/a.ts", operation: "add", diff: "+  1 hello" },
        { filePath: "gone.ts", operation: "delete", diff: "-  1 bye" },
      ],
    },
  });
  assert.deepEqual(paths(content, results(result), "/repo"), ["/repo/src/a.ts"]);
});
