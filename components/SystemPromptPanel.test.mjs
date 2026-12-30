import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  alias: { "@": fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "") },
});
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { SystemPromptPanel } = await jiti.import("./SystemPromptPanel.tsx");

const render = (props) => renderToStaticMarkup(React.createElement(SystemPromptPanel, {
  cwd: "/repo", loading: false, onOpenFile() {}, translate: (key, params) => params ? `${key} ${params.name}` : key, ...props,
}));

test("the panel lists the prompt's sections beside the whole text", () => {
  const html = render({
    prompt: "You are pi.\n\n<rules>\n- one\n</rules>\n\n<project_context>\nInstructions:\n\n"
      + '<project_instructions path="/repo/AGENTS.md">\nMine\n</project_instructions>\n</project_context>\n\n<cwd>\n/repo\n</cwd>',
  });
  assert.deepEqual([...html.matchAll(/<button[^>]*><code>([^<]*)<\/code>/g)].map((match) => match[1]),
    ["preamble", "rules", "project_context", "./AGENTS.md", "cwd"]);
  assert.match(html, /title="\/repo\/AGENTS\.md"/);
  // Only the context file has a key that opens it.
  assert.deepEqual([...html.matchAll(/class="system-info-open" aria-label="([^"]*)"/g)].map((match) => match[1]),
    ["chat.openWrittenFile ./AGENTS.md"]);
  assert.equal(html.match(/aria-current/g).length, 1);
  assert.match(html, /You are pi\./);
  assert.match(html, /&lt;\/cwd&gt;/);
});

test("a prompt in one piece, an empty one and one not loaded show no list", () => {
  assert.doesNotMatch(render({ prompt: "Only the folder's notes." }), /<nav/);
  assert.match(render({ prompt: "" }), /system\.empty/);
  assert.match(render({ prompt: null }), /system\.load/);
  assert.match(render({ prompt: null, loading: true }), /system\.loading/);
});
