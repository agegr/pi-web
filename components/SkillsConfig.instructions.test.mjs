import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { resolveSkillLink, scrollSkillInstructions, skillInstructionsBody } = await jiti.import("./SkillsConfig.tsx");
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { MarkdownBody } = await jiti.import("./MarkdownBody.tsx");
const { loadHtmlParser } = await jiti.import("@/lib/markdown");
await loadHtmlParser();

test("skill instructions omit frontmatter and preserve the Markdown body", () => {
  assert.equal(
    skillInstructionsBody("---\nname: example\ndescription: Example\n---\n\n# Instructions\n\n- One\n"),
    "# Instructions\n\n- One",
  );
});

test("a skill file's first heading that only repeats the skill's name is dropped", () => {
  const file = "---\nname: bird\n---\n\n# bird\n\nUse the wrapper.\n\n## bird\n";
  assert.equal(skillInstructionsBody(file, "bird"), "Use the wrapper.\n\n## bird");
  assert.equal(skillInstructionsBody("## Bird ##\nText", "bird"), "Text");
  // Any other first heading, or no name (another document of the skill), stays.
  assert.equal(skillInstructionsBody("# Bird CLI\n\nText", "bird"), "# Bird CLI\n\nText");
  assert.equal(skillInstructionsBody(file), "# bird\n\nUse the wrapper.\n\n## bird");
});

const link = (document, anchor = "") => ({ document, anchor });

for (const [name, from, cases] of [
  ["anchors stay in the current document and decode once", "guides/intro.md", [
    ["#", link("guides/intro.md")],
    ["#install", link("guides/intro.md", "install")],
    ["#caf%C3%A9%20notes", link("guides/intro.md", "café notes")],
    ["#literal%2520anchor", link("guides/intro.md", "literal%20anchor")],
    ["intro.md#part%23two", link("guides/intro.md", "part#two")],
    ["./intro.md#usage", link("guides/intro.md", "usage")],
  ]],
  ["encoded file names keep URL delimiters and Unicode", "SKILL.md", [
    ["guides/first%20steps.md", link("guides/first steps.md")],
    ["caf%C3%A9.MD#r%C3%A9sum%C3%A9", link("café.MD", "résumé")],
    ["C%23%20guide.markdown#intro", link("C# guide.markdown", "intro")],
    ["literal%2520name.md", link("literal%20name.md")],
    ["guides%2Fintro.md", link("guides/intro.md")],
    ["bad%.md", link("bad%.md")],
  ]],
  ["nested links resolve from the linking document's folder", "guides/deep/start.md", [
    ["next.md", link("guides/deep/next.md")],
    ["../overview.md", link("guides/overview.md")],
    ["../../SKILL.md#final", link("SKILL.md", "final")],
    ["./child/../next.md", link("guides/deep/next.md")],
    [".././other//intro.md", link("guides/other/intro.md")],
    ["%2e%2e/%2e%2e/SKILL.md", link("SKILL.md")],
    ["../../../outside.md", link("../outside.md")],
  ]],
  ["paths past the skill folder stay for the route to refuse", "SKILL.md", [
    ["../outside.md", link("../outside.md")],
    ["child/../../outside.md", link("../outside.md")],
    ["%2e%2e%2Foutside.md", link("../outside.md")],
    ["../../a/b.md", link("../../a/b.md")],
    ["/etc/secret.md", link("/etc/secret.md")],
    ["%2Fetc/../secret.md#x", link("/etc/../secret.md", "x")],
    ["docs\\next.md", link("docs\\next.md")],
    ["C:/Users/me/notes.md", link("C:/Users/me/notes.md")],
  ]],
]) {
  test(`skill links: ${name}`, () => {
    for (const [href, expected] of cases) {
      assert.deepEqual(resolveSkillLink(href, from), expected, href);
    }
  });
}

test("skill document links scroll to headings, HTML anchors, and footnotes, or the top when empty or missing", () => {
  globalThis.CSS ??= { escape: (value) => value.replace(/["\\]/g, "\\$&") };
  const html = renderToStaticMarkup(
    React.createElement(I18nProvider, null,
      React.createElement(MarkdownBody, { onNavigateLink() {} },
        '# Setup\n\nSee note[^1] and [Section 2](#s2).\n\n<a id="s2"></a>\n\n[^1]: Footnote',
      ),
    ),
  );
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const headings = new Set([...html.matchAll(/data-heading-anchor="([^"]+)"/g)].map((m) => m[1]));

  const navigate = (href) => {
    const { anchor } = resolveSkillLink(href, "SKILL.md");
    let scrolled = null;
    const root = {
      scrollIntoView: () => { scrolled = "root"; },
      querySelector(selector) {
        for (const [, id] of selector.matchAll(/\[id="([^"]+)"\]/g)) {
          if (ids.has(id)) return { parentElement: root, scrollIntoView: () => { scrolled = `id:${id}`; } };
        }
        for (const [, slug] of selector.matchAll(/\[data-heading-anchor="([^"]+)"\]/g)) {
          if (headings.has(slug)) return { parentElement: root, scrollIntoView: () => { scrolled = `heading:${slug}`; } };
        }
        return null;
      },
    };
    scrollSkillInstructions(root, anchor);
    return scrolled;
  };

  assert.equal(navigate("#setup"), "heading:setup");
  assert.equal(navigate("#s2"), "id:user-content-s2");
  assert.equal(navigate("guides/intro.md#s2"), "id:user-content-s2");
  assert.equal(navigate("#user-content-fn-1"), "id:user-content-user-content-fn-1");
  assert.equal(navigate("#user-content-fnref-1"), "id:user-content-user-content-fnref-1");
  assert.equal(navigate("#"), "root");
  assert.equal(navigate("guides/intro.md"), "root");
  assert.equal(navigate("#missing"), "root");
});
