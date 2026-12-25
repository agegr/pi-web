import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { getPackageDir } from "@earendil-works/pi-coding-agent";

import { splitSystemPrompt } from "./system-prompt-parts.ts";

// The SDK root does not export its prompt builder. The split reads the text this writes, so an
// upgrade that changes the format must fail here.
const { buildSystemPrompt, buildSystemPromptSections } = await import(
  pathToFileURL(join(getPackageDir(), "dist/core/system-prompt.js")).href
);

const joined = (parts) => parts.map((part) => part.tag + part.text).join("");
const names = (parts) => parts.map((part) => part.name);

const OPTIONS = {
  cwd: "/repo",
  model: { id: "m", name: "Model", provider: "p" },
  toolSnippets: { read: "Read a file" },
  appendSystemPrompt: "Appended by the user.",
  contextFiles: [
    { path: "/home/u/.pi/agent/AGENTS.md", content: "Global rules\n" },
    { path: "/repo/AGENTS.md", content: "Project rules" },
  ],
  skills: [{ name: "pdf", description: "Reads PDFs", filePath: "/s/pdf/SKILL.md", baseDir: "/s/pdf" }],
  sections: { from_extension: "An extension's section" },
};

test("pi's prompt splits into its own sections, the context files apart, with no text lost", () => {
  const prompt = buildSystemPrompt(OPTIONS);
  const parts = splitSystemPrompt(prompt);
  assert.deepEqual(names(parts.filter((part) => !part.file)), Object.keys(buildSystemPromptSections(OPTIONS)));
  assert.deepEqual(names(parts.filter((part) => part.file)), OPTIONS.contextFiles.map((file) => file.path));
  assert.equal(parts.findIndex((part) => part.file), names(parts).indexOf("project_context") + 1);
  assert.equal(joined(parts), prompt);
  assert.equal(parts[0].tag, "");
  assert.equal(parts.find((part) => part.name === "rules").tag, "<rules>");
  assert.equal(parts.find((part) => part.name === "/repo/AGENTS.md").tag, '<project_instructions path="/repo/AGENTS.md">');
});

test("tags a context file quotes start no part and end none", () => {
  const content = [
    "pi writes:", "<rules>\n- one\n</rules>", "and", "<project_context>\nx\n</project_context>", "then",
    '<project_instructions path="quoted.md">\ny\n</project_instructions>', "end\n",
  ].join("\n\n");
  const options = { ...OPTIONS, contextFiles: [{ path: "/repo/AGENTS.md", content }] };
  const parts = splitSystemPrompt(buildSystemPrompt(options));
  assert.deepEqual(names(parts.filter((part) => !part.file)), Object.keys(buildSystemPromptSections(options)));
  assert.ok(parts.find((part) => part.name === "/repo/AGENTS.md").text.includes("quoted.md"));
  assert.equal(joined(parts), buildSystemPrompt(options));
});

test("a custom prompt keeps its text in the preamble, whatever blank lines it ends with", () => {
  const customPrompt = "You are mine.\n\n<style>\nshort\n</style>\n\nMore prose.\n\n\n";
  const prompt = buildSystemPrompt({ ...OPTIONS, customPrompt });
  const parts = splitSystemPrompt(prompt);
  assert.deepEqual(names(parts).slice(0, 2), ["preamble", "addendum"]);
  assert.ok(parts[0].text.startsWith(customPrompt));
  assert.equal(joined(parts), prompt);
});

test("a prompt without pi's tags is one part, an empty one none", () => {
  assert.deepEqual(splitSystemPrompt("Rules of the folder.\n\nMore."), [
    { name: "preamble", file: false, tag: "", text: "Rules of the folder.\n\nMore." },
  ]);
  assert.deepEqual(splitSystemPrompt(""), []);
});
