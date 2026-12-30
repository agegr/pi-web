import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  loadHtmlParser,
  jumpToMarkdownFragment,
  markdownAppUrlTransform,
  markdownDocumentRehypePlugins,
  markdownPreviewRehypePlugins,
  markdownPreviewRemarkPlugins,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  scrollToMarkdownFragment,
} = await jiti.import("./markdown.ts");

await loadHtmlParser();

// Both pipelines that render Markdown in the app: the chat one and the file
// preview one. The sanitizer that prefixes `id`s sits in both, so the matching
// fragment-link rule must hold in both.
const pipelines = [
  ["chat", markdownRemarkPlugins, markdownRehypePlugins],
  ["file preview", markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins],
];

function render(markdown, remarkPlugins, rehypePlugins) {
  return renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins,
    rehypePlugins,
    urlTransform: markdownAppUrlTransform,
  }, markdown));
}

describe("fragment links follow the sanitizer's id prefix", () => {
  it("keeps a hand-written anchor pair consistent in chat and file previews", () => {
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      const html = render('<a id="s2"></a>\n\n[S2](#s2)', remarkPlugins, rehypePlugins);
      assert.ok(html.includes('id="user-content-s2"'), `${name}: ${html}`);
      assert.ok(html.includes('href="#user-content-s2"'), `${name}: ${html}`);
    }
  });

  it("rewrites the fragment of a raw-HTML anchor as well", () => {
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      const html = render('<a href="#s2">raw</a>', remarkPlugins, rehypePlugins);
      assert.ok(html.includes('href="#user-content-s2"'), `${name}: ${html}`);
    }
  });

  it("keeps footnote links reaching their elements", () => {
    // mdast-util-to-hast generates footnote ids and hrefs already carrying the
    // prefix, and sanitizing prefixes the id once more — an href left as
    // generated would strand every footnote link behind the doubled prefix.
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      const html = render("text[^1]\n\n[^1]: the note", remarkPlugins, rehypePlugins);
      const hrefs = [...html.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]);
      const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]));
      assert.ok(hrefs.length >= 2, `${name}: expected footnote links, got ${html}`);
      for (const href of hrefs) {
        assert.ok(ids.has(href), `${name}: #${href} has no element in ${html}`);
      }
    }
  });

  it("gives file-preview headings anchors for prefixed fragment links", () => {
    const markdown = "# Setup **guide**!\n\n## Details\n\n[Jump](#setup-guide)";
    const preview = render(markdown, markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins);
    assert.match(preview, /<h1[^>]*data-heading-anchor="setup-guide"[^>]*>Setup <strong>guide<\/strong>!<\/h1>/, preview);
    assert.match(preview, /data-heading-anchor="details"/, preview);
    assert.match(preview, /<a href="#user-content-setup-guide">Jump<\/a>/, preview);
    const chat = render(markdown, markdownRemarkPlugins, markdownRehypePlugins);
    assert.doesNotMatch(chat, /data-heading-anchor/, chat);
  });

  it("does not touch external fragments or a bare hash", () => {
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      const html = render("[ext](https://example.com/docs#section) and [top](#)", remarkPlugins, rehypePlugins);
      assert.ok(html.includes('href="https://example.com/docs#section"'), `${name}: ${html}`);
      assert.ok(html.includes('href="#"'), `${name}: ${html}`);
    }
  });
});

describe("jumpToMarkdownFragment", () => {
  function click(href, overrides = {}) {
    const calls = { prevented: false, selector: null, scrolled: null, root: null };
    const target = { scrollIntoView: (options) => { calls.scrolled = options; } };
    const event = {
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      currentTarget: {
        getAttribute: (name) => (name === "href" ? href : null),
        closest: (selector) => {
          calls.root = selector;
          return { querySelector: (query) => { calls.selector = query; return target; } };
        },
      },
      preventDefault: () => { calls.prevented = true; },
      ...overrides,
    };
    jumpToMarkdownFragment(event);
    return calls;
  }

  globalThis.CSS ??= { escape: (value) => value.replace(/["\\]/g, "\\$&") };

  it("scrolls to the element within the link's own rendered document", () => {
    const calls = click("#user-content-caf%C3%A9");
    assert.equal(calls.prevented, true);
    assert.equal(calls.root, ".markdown-body");
    assert.equal(calls.selector, '[id="user-content-café"], a[name="user-content-café"], [data-heading-anchor="café"]');
    assert.deepEqual(calls.scrolled, { block: "start" });
  });

  it("matches a file-preview heading's data-heading-anchor after dropping the clobber prefix", () => {
    const calls = click("#user-content-setup-guide");
    assert.equal(calls.prevented, true);
    assert.equal(calls.selector, '[id="user-content-setup-guide"], a[name="user-content-setup-guide"], [data-heading-anchor="setup-guide"]');
    assert.deepEqual(calls.scrolled, { block: "start" });
  });

  it("opens nested details before scrolling, but only inside this Markdown document", () => {
    const outside = { tagName: "DETAILS", open: false };
    const root = { parentElement: outside, querySelector: () => target };
    const outer = { tagName: "DETAILS", open: false, parentElement: root };
    const inner = { tagName: "DETAILS", open: false, parentElement: outer };
    const target = {
      parentElement: { tagName: "DIV", parentElement: inner },
      scrollIntoView() { openedAtScroll = [inner.open, outer.open, outside.open]; },
    };
    let openedAtScroll;
    click("#user-content-setup", {
      currentTarget: { getAttribute: () => "#user-content-setup", closest: () => root },
    });
    assert.deepEqual(openedAtScroll, [true, true, false]);
  });

  it("keeps a bare hash off the URL and leaves other links and modified clicks alone", () => {
    assert.deepEqual(click("#"), { prevented: true, selector: null, scrolled: null, root: null });
    assert.equal(click("other.md").prevented, false);
    assert.equal(click("#x", { metaKey: true }).prevented, false);
    assert.equal(click("#x", { button: 1 }).prevented, false);
  });

  it("lands unprefixed skill-document headings, HTML anchors, and footnotes after sanitization", () => {
    const html = render(
      '# Setup **guide**!\n\nSee note[^1], [S2](#s2), and [Named](#named).\n\n<a id="s2"></a>\n<a name="named"></a>\n\n[^1]: Footnote',
      markdownRemarkPlugins,
      markdownDocumentRehypePlugins,
    );
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const names = new Set([...html.matchAll(/<a[^>]*\sname="([^"]+)"/g)].map((m) => m[1]));
    const headings = new Set([...html.matchAll(/data-heading-anchor="([^"]+)"/g)].map((m) => m[1]));

    const findInRenderedHtml = (selector) => {
      for (const [, id] of selector.matchAll(/\[id="([^"]+)"\]/g)) if (ids.has(id)) return `id:${id}`;
      for (const [, name] of selector.matchAll(/a\[name="([^"]+)"\]/g)) if (names.has(name)) return `name:${name}`;
      for (const [, slug] of selector.matchAll(/\[data-heading-anchor="([^"]+)"\]/g)) if (headings.has(slug)) return `heading:${slug}`;
      return null;
    };

    const jump = (anchor) => {
      let landed = null;
      const details = { tagName: "DETAILS", open: false };
      const root = {
        parentElement: { tagName: "DETAILS", open: false },
        querySelector(selector) {
          const hit = findInRenderedHtml(selector);
          if (!hit) return null;
          details.parentElement = root;
          return { parentElement: details, scrollIntoView: (opts) => { landed = { hit, opts, opened: details.open, outsideOpened: root.parentElement.open }; } };
        },
      };
      const found = scrollToMarkdownFragment(root, anchor);
      return { found, landed };
    };

    assert.deepEqual(jump("setup-guide"), { found: true, landed: { hit: "heading:setup-guide", opts: { block: "start" }, opened: true, outsideOpened: false } });
    assert.deepEqual(jump("s2"), { found: true, landed: { hit: "id:user-content-s2", opts: { block: "start" }, opened: true, outsideOpened: false } });
    assert.deepEqual(jump("named"), { found: true, landed: { hit: "name:user-content-named", opts: { block: "start" }, opened: true, outsideOpened: false } });
    assert.deepEqual(jump("user-content-fn-1"), { found: true, landed: { hit: "id:user-content-user-content-fn-1", opts: { block: "start" }, opened: true, outsideOpened: false } });
    assert.deepEqual(jump("user-content-fnref-1"), { found: true, landed: { hit: "id:user-content-user-content-fnref-1", opts: { block: "start" }, opened: true, outsideOpened: false } });
    assert.deepEqual(jump(""), { found: false, landed: null });
    assert.deepEqual(jump("missing"), { found: false, landed: null });
  });
});
