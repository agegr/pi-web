import assert from "node:assert/strict";
import test from "node:test";
import {
  collectMarkdownTocHeadings,
  extractVisibleHeadingText,
  filterMarkdownTocHeadings,
  findActiveTocIndex,
  scrollToMarkdownHeading,
} from "./markdown-toc.ts";

function textNode(value) {
  return { nodeType: 3, nodeValue: value };
}

function el(tagName, { attrs = {}, classes = [], children = [], top = 0 } = {}) {
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    childNodes: children,
    classList: { contains: (name) => classes.includes(name) },
    getAttribute: (name) => {
      if (name === "class") return classes.join(" ");
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    getBoundingClientRect: () => ({ top }),
  };
}

function previewContainer(headings) {
  return {
    querySelectorAll: () => headings,
    querySelector: (selector) => {
      const match = /^\[data-heading-anchor="(.*)"\]$/.exec(selector);
      if (!match) return null;
      const wanted = match[1].replace(/\\(["\\])/g, "$1");
      return headings.find((h) => h.getAttribute("data-heading-anchor") === wanted) ?? null;
    },
  };
}

test("extractVisibleHeadingText skips KaTeX mathml to avoid duplicated formula text", () => {
  const heading = el("h2", {
    attrs: { "data-heading-anchor": "energy-e--mc2" },
    children: [
      textNode("Energy "),
      el("span", {
        classes: ["katex"],
        children: [
          el("span", { classes: ["katex-mathml"], children: [textNode("E=mc^2")] }),
          el("span", { classes: ["katex-html"], children: [textNode("E = mc²")] }),
        ],
      }),
    ],
  });
  assert.equal(extractVisibleHeadingText(heading), "Energy E = mc²");
});

test("collectMarkdownTocHeadings normalizes indentation from shallowest heading and skips blank headings", () => {
  const headings = [
    el("h2", { attrs: { "data-heading-anchor": "overview" }, children: [textNode("Overview")] }),
    el("h3", { attrs: { "data-heading-anchor": "" }, children: [textNode("   ")] }),
    el("h3", { attrs: { "data-heading-anchor": "details" }, children: [textNode("  Details\n  here ")] }),
    el("h4", { attrs: { "data-heading-anchor": "sub" }, children: [textNode("Sub")] }),
    el("h2", { attrs: { "data-heading-anchor": "details-1" }, children: [textNode("Details")] }),
  ];

  const toc = collectMarkdownTocHeadings(previewContainer(headings));
  assert.deepEqual(toc, [
    { level: 2, indent: 0, text: "Overview", anchor: "overview", index: 0 },
    { level: 3, indent: 1, text: "Details here", anchor: "details", index: 2 },
    { level: 4, indent: 2, text: "Sub", anchor: "sub", index: 3 },
    { level: 2, indent: 0, text: "Details", anchor: "details-1", index: 4 },
  ]);
  assert.deepEqual(collectMarkdownTocHeadings(null), []);
});

test("filterMarkdownTocHeadings matches multi-term case-insensitive queries", () => {
  const items = [
    { level: 1, indent: 0, text: "API Authentication", anchor: "api-auth", index: 0 },
    { level: 2, indent: 1, text: "OAuth Flow", anchor: "oauth", index: 1 },
    { level: 2, indent: 1, text: "Rate Limiting", anchor: "rate-limiting", index: 2 },
  ];

  assert.equal(filterMarkdownTocHeadings(items, "  ").length, 3);
  assert.deepEqual(
    filterMarkdownTocHeadings(items, "auth api").map((item) => item.anchor),
    ["api-auth"],
  );
  assert.deepEqual(
    filterMarkdownTocHeadings(items, "flow").map((item) => item.anchor),
    ["oauth"],
  );
  assert.deepEqual(filterMarkdownTocHeadings(items, "missing"), []);
});

test("findActiveTocIndex tracks the last heading at or above the top threshold", () => {
  const headings = [
    el("h1", { attrs: { "data-heading-anchor": "intro" }, children: [textNode("Intro")], top: 120 }),
    el("h2", { attrs: { "data-heading-anchor": "setup" }, children: [textNode("Setup")], top: 440 }),
    el("h2", { attrs: { "data-heading-anchor": "usage" }, children: [textNode("Usage")], top: 820 }),
  ];
  const scrollBox = { scrollTop: 0, getBoundingClientRect: () => ({ top: 100 }) };

  // First heading is within 40px of container top (120 - 100 = 20 <= 40).
  assert.equal(findActiveTocIndex(previewContainer(headings), scrollBox), 0);

  // Scrolled past Setup, Usage still below threshold.
  headings[0].getBoundingClientRect = () => ({ top: -200 });
  headings[1].getBoundingClientRect = () => ({ top: 130 });
  headings[2].getBoundingClientRect = () => ({ top: 510 });
  assert.equal(findActiveTocIndex(previewContainer(headings), scrollBox), 1);

  // Above the first heading (e.g. tall frontmatter card).
  headings[0].getBoundingClientRect = () => ({ top: 260 });
  headings[1].getBoundingClientRect = () => ({ top: 580 });
  assert.equal(findActiveTocIndex(previewContainer(headings), scrollBox), null);
});

test("scrollToMarkdownHeading updates scrollContainer.scrollTop directly without scrollIntoView", () => {
  const headings = [
    el("h1", { attrs: { "data-heading-anchor": "dup" }, children: [textNode("Dup")], top: 140 }),
    el("h2", { attrs: { "data-heading-anchor": "dup-1" }, children: [textNode("Dup")], top: 640 }),
  ];
  const scrollBox = {
    scrollTop: 200,
    getBoundingClientRect: () => ({ top: 100 }),
  };

  // Relative offset = 640 - 100 = 540; absolute = 540 + 200 = 740; minus 12px padding = 728.
  const ok = scrollToMarkdownHeading(
    scrollBox,
    previewContainer(headings),
    { index: 1, anchor: "dup-1" },
  );
  assert.equal(ok, true);
  assert.equal(scrollBox.scrollTop, 728);
});

test("collectMarkdownTocHeadings and scrollToMarkdownHeading work without data-heading-anchor", () => {
  const headings = [
    el("h1", { children: [textNode("Title")], top: 120 }),
    el("h2", { children: [textNode("Section")], top: 500 }),
  ];
  const toc = collectMarkdownTocHeadings(previewContainer(headings));
  assert.deepEqual(toc, [
    { level: 1, indent: 0, text: "Title", anchor: "", index: 0 },
    { level: 2, indent: 1, text: "Section", anchor: "", index: 1 },
  ]);

  const scrollBox = { scrollTop: 0, getBoundingClientRect: () => ({ top: 100 }) };
  assert.equal(scrollToMarkdownHeading(scrollBox, previewContainer(headings), toc[1]), true);
  assert.equal(scrollBox.scrollTop, 388);
});
