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
const { SystemPromptPanel, decodePromptEntities } = await jiti.import("./SystemPromptPanel.tsx");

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
  assert.deepEqual([...html.matchAll(/class="open-file-key" aria-label="([^"]*)"/g)].map((match) => match[1]),
    ["chat.openWrittenFile ./AGENTS.md"]);
  assert.equal(html.match(/aria-current/g).length, 1);
  assert.match(html, /You are pi\./);
  assert.match(html, /&lt;\/cwd&gt;/);
});

test("prompt entities unfold once, never twice", () => {
  assert.equal(decodePromptEntities(`<description>Triggers on &quot;add a transition&quot;.</description>`),
    `<description>Triggers on "add a transition".</description>`);
  assert.equal(decodePromptEntities("it&#39;s &lt;fine&gt; &amp; stable &apos;ok&apos;"),
    "it's <fine> & stable 'ok'");

  // A source that already contained the literal entity text must survive one round, intact.
  assert.equal(decodePromptEntities("&amp;quot;"), "&quot;");
  assert.equal(decodePromptEntities("&amp;#39;"), "&#39;");

  // Unknown or malformed entities are left as written.
  assert.equal(decodePromptEntities("&nbsp; &#8212; &amp"), "&nbsp; &#8212; &amp");
  assert.equal(decodePromptEntities(""), "");
});

test("the panel unfolds the skills block's entities once and keeps its sections", () => {
  const prompt = [
    "You are pi.",
    "",
    "<skills>",
    "<available_skills>",
    "  <skill>",
    "    <name>transition-helper</name>",
    "    <description>Use when the user says &quot;add a transition&quot; — it&apos;s tricky &amp; &lt;fast&gt;. Literal &amp;quot; stays.</description>",
    "  </skill>",
    "</available_skills>",
    "</skills>",
    "",
    "<project_context>",
    "Instructions:",
    "",
    '<project_instructions path="/repo/AGENTS.md">',
    'Say &quot;hello&quot; and keep &amp;quot;literal&amp;quot;.',
    "</project_instructions>",
    "</project_context>",
    "",
    "<cwd>",
    "/repo",
    "</cwd>",
  ].join("\n");
  const html = render({ prompt });
  assert.deepEqual([...html.matchAll(/<button[^>]*><code>([^<]*)<\/code>/g)].map((match) => match[1]),
    ["preamble", "skills", "project_context", "./AGENTS.md", "cwd"]);
  assert.match(html, /title="\/repo\/AGENTS\.md"/);
  assert.deepEqual([...html.matchAll(/class="open-file-key" aria-label="([^"]*)"/g)].map((match) => match[1]),
    ["chat.openWrittenFile ./AGENTS.md"]);
  assert.match(html, /<span class="system-prompt-tag">&lt;skills&gt;<\/span>/);
  // Escaped quotes, apostrophes, ampersands and angle brackets read as authored.
  assert.match(html, /Use when the user says &quot;add a transition&quot; — it&#x27;s tricky &amp; &lt;fast&gt;\./);
  // A prompt that really contained "&quot;" came as "&amp;quot;" and unfolds one round, to &quot;.
  assert.match(html, /Literal &amp;quot; stays\./);
  assert.match(html, /Say &quot;hello&quot; and keep &amp;quot;literal&amp;quot;\./);
});

test("a prompt in one piece, an empty one and one not loaded show no list", () => {
  assert.doesNotMatch(render({ prompt: "Only the folder's notes." }), /<nav/);
  assert.match(render({ prompt: "" }), /system\.empty/);
  assert.match(render({ prompt: null }), /system\.load/);
  assert.match(render({ prompt: null, loading: true }), /system\.loading/);
});
