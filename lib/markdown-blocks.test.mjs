import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";

const { outlineBlocks, parseFenceBlock, splitMarkdownBlocks } = await createJiti(import.meta.url).import("./markdown-blocks.ts");

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkRehype, { allowDangerousHtml: true });

function strip(node) {
  if (Array.isArray(node)) return node.map(strip);
  if (!node || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).filter(([key]) => key !== "position").map(([key, value]) => [key, strip(value)]));
}

// The rendered blocks, ignoring the "\n" text nodes remark-rehype puts between them.
function render(markdown) {
  const tree = processor.runSync(processor.parse(markdown));
  return strip(tree.children.filter((node) => !(node.type === "text" && /^\s*$/.test(node.value))));
}

function renderSplit(markdown) {
  return splitMarkdownBlocks(markdown).flatMap(render);
}

const DOCUMENT = [
  "## 渲染性能",
  "",
  "浏览器每帧大约有 16ms，`requestAnimationFrame` 里只做读取。",
  "",
  "1. 第一步",
  "",
  "2. 第二步，松散列表",
  "   继续这一项",
  "",
  "   第二段，缩进",
  "",
  "- tight",
  "- list",
  "",
  "```ts",
  "const a = 1;",
  "",
  "",
  "const b = 2;",
  "```",
  "",
  "| 指标 | 值 |",
  "| --- | --- |",
  "| FPS | 60 |",
  "",
  "$$",
  "a + b",
  "",
  "c",
  "$$",
  "",
  "    indented code",
  "",
  "    more indented code",
  "",
  "> quote",
  "",
  "> another quote",
  "",
  "~~~",
  "tilde fence",
  "",
  "```",
  "~~~",
  "",
  "Text with `$$` in code and a trailing paragraph.",
  "",
  "Final paragraph **bold**.",
].join("\n");

test("the blocks join back to the input", () => {
  for (const markdown of [DOCUMENT, "", "one", "a\n\nb\n", "a\r\n\r\nb", "\n\n\nx\n\n"]) {
    assert.equal(splitMarkdownBlocks(markdown).join(""), markdown);
  }
});

test("splits only where the next block cannot continue the previous one", () => {
  const blocks = splitMarkdownBlocks(DOCUMENT);
  assert.ok(blocks.length >= 8, `expected several blocks, got ${blocks.length}`);
  assert.ok(blocks.some((block) => block.startsWith("```ts") && block.includes("const b = 2;")), "a fence stays whole");
  assert.ok(blocks.some((block) => block.includes("1. 第一步") && block.includes("第二段，缩进")), "a loose list stays whole");
  assert.ok(blocks.some((block) => block.startsWith("$$") && block.includes("c\n$$")), "display math stays whole");
});

test("every streamed prefix renders the same split as whole", () => {
  for (let end = 1; end <= DOCUMENT.length; end++) {
    const prefix = DOCUMENT.slice(0, end);
    assert.deepEqual(renderSplit(prefix), render(prefix), `prefix of ${end} characters:\n${prefix}`);
  }
});

/** What the minimap lists of a reply: its top-level h1-h3 with their place among all it renders, else its first paragraph. */
function outline(markdown) {
  const tree = processor.parse(markdown);
  const places = new Map();
  let next = 0;
  const visit = (node) => {
    if (node.type === "footnoteDefinition") return;
    if (node.type === "heading" && node.depth <= 3) places.set(node, next++);
    else if (node.type === "html") next += node.value.match(/<h[1-3](?=[\s/>])/gi)?.length ?? 0;
    node.children?.forEach(visit);
  };
  visit(tree);
  const headings = tree.children.filter((node) => places.has(node));
  if (headings.length > 0) return headings.map((node) => [places.get(node), strip(node)]);
  return strip(tree.children.find((node) => node.type === "paragraph") ?? null);
}

test("the blocks kept for an outline give the outline of the whole reply", () => {
  const cases = [
    DOCUMENT,
    "Text.\n\n> ## Quoted\n\nMore.\n\n## Real",
    "Text.\n\n> Quoted\n> ===\n\n- item\n\n  Listed\n  ---\n\nMore.\n\nReal\n---\n\nEnd.",
    "Text <h3>inline</h3>\n\nMore.\n\n## Real",
    "Text.\n\n<H2>Raw</H2>\n\nMore.\n\n## Real",
    "Text.\n\n```sh\n# a comment\n```\n\nMore.\n\n## Real",
    "```sh\n# a comment\n```\n\nMentions #12 only.\n\nMore.",
    "- list\n\n1. first\n\n> quote\n\n| a |\n| - |\n\n**First** paragraph.\n\nSecond.\n\n#### Deep",
    "a | b\n- | -\n\nFirst paragraph.\n\nSecond.",
    "a\n:-\n\nFirst paragraph.\n\nSecond.",
    "Text [a][b].\n\nMore.\n\n## See [a][b]\n\n[b]: https://example.com",
    "Text.\r\n\r\nMore.\r\n\r\n## Real\r\n",
    "Text.\r\r## Real",
    "Text.\n\n#\n\n##\tTab\n\nMore.",
  ];
  for (const markdown of cases) {
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(outline(outlineBlocks(prefix)), outline(prefix), JSON.stringify(prefix));
    }
  }
});

test("an outline leaves out the prose and code below its first paragraph", () => {
  const body = "Prose.\n\n- a list\n\n```sh\n# a comment\n```\n\n";
  assert.equal(outlineBlocks(`First.\n\n${body}## Title\n\n${body}`), "First.\n\n## Title\n\n");
  assert.equal(outlineBlocks(`First.\n\n${body}`), "First.\n\n");
});

test("raw HTML stops the splitting", () => {
  const details = "Intro\n\n<details>\n<summary>more</summary>\n\nhidden\n\n</details>\n\nAfter";
  assert.deepEqual(splitMarkdownBlocks(details), ["Intro\n\n", "<details>\n<summary>more</summary>\n\nhidden\n\n</details>\n\nAfter"]);
  const inline = "Hello <b>world\n\nmore</b>\n\nlast";
  assert.deepEqual(splitMarkdownBlocks(inline), [inline]);
});

// Chat has no front matter (#2011): a leading `---` block is a rule and blocks.
test("a reply opening with a rule splits like any other", () => {
  for (const markdown of ["---\n\n## Hidden\n\ntext\n\n---\n\nrest", "---\ntitle: x\n\nother: y\n---\n\nBody"]) {
    assert.ok(splitMarkdownBlocks(markdown).length > 1);
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(renderSplit(prefix), render(prefix), prefix);
    }
  }
});

test("a triple-backtick code span opens no fence, and one on a list marker's line does", () => {
  assert.deepEqual(splitMarkdownBlocks("```npm test``` runs it.\n\nNext.\n\nLast."), [
    "```npm test``` runs it.\n\n", "Next.\n\n", "Last.",
  ]);
  const item = "- ```js\n  a();\n\n  b();\n  ```\n\n";
  assert.deepEqual(splitMarkdownBlocks(`${item}Next.\n\nLast.`), [item, "Next.\n\n", "Last."]);
  // Never closed: it ends with its item.
  const unclosed = "10. ```js\n    a();\n\n";
  assert.deepEqual(splitMarkdownBlocks(`${unclosed}Next.\n\nLast.`), [unclosed, "Next.\n\n", "Last."]);
});

test("a line of spaced list markers is read in linear time", () => {
  const line = `${"*   ".repeat(16)}*`;
  const started = performance.now();
  assert.deepEqual(splitMarkdownBlocks(`${line}\n\nNext.`), [`${line}\n\n`, "Next."]);
  assert.ok(performance.now() - started < 200);
});

test("fence-like code lines with trailing content do not close a streaming fence", () => {
  for (const marker of ["```", "~~~"]) {
    const markdown = `${marker}text\nfirst\n${marker}still code\n\nsecond\n${marker}\n\nAfter`;
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(renderSplit(prefix), render(prefix), prefix);
    }
  }
});

test("streamed reference links and footnotes share definitions across paragraphs", () => {
  for (const markdown of [
    "Read [the guide][guide].\n\n[guide]: https://example.com/guide",
    "[guide]: https://example.com/guide\n\nRead [the guide][guide].",
    "Read [the guide][guide].\n\n> [guide]: https://example.com/guide",
    "![diagram][image]\n\n[image]: https://example.com/diagram.png",
    "Note[^1].\n\n[^1]: Footnote text",
  ]) {
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(renderSplit(prefix), render(prefix), prefix);
    }
  }
});

test("a ]: outside a definition line keeps the splitting", () => {
  const markdown = "Skip the flag:\n\n```python\nfor x in items[1:]:\n    if items[0]:\n        print(x)\n```\n\nThe key `map[k]:` is read once.\n\nDone.";
  assert.equal(splitMarkdownBlocks(markdown).length, 4);
});

test("fenced code inside a blockquote hides $$, <tags> and [k]: from prose scanning", () => {
  const mathAfterQuotedFence = "> ```sh\n> echo $$\n> ```\n\n$$\na + b\n\nc\n$$\n\nDone.";
  assert.deepEqual(splitMarkdownBlocks(mathAfterQuotedFence), [
    "> ```sh\n> echo $$\n> ```\n\n",
    "$$\na + b\n\nc\n$$\n\n",
    "Done.",
  ]);
  for (let end = 1; end <= mathAfterQuotedFence.length; end++) {
    const prefix = mathAfterQuotedFence.slice(0, end);
    assert.deepEqual(renderSplit(prefix), render(prefix), `prefix of ${end} characters:\n${prefix}`);
  }

  // Generic `<string>` and `[k]:` inside a quoted fence must not disable splitting after it.
  const quotedTs = [
    "> ```ts",
    "> function load(): Promise<string> {",
    ">   [key]: value;",
    "> }",
    "> ```",
    "",
    "First paragraph after quote.",
    "",
    "Second paragraph after quote.",
  ].join("\n");
  assert.equal(splitMarkdownBlocks(quotedTs).length, 3);

  // Extra `>` inside a quoted fence is code, not a closing level; a list-item fence inside a
  // quote keeps `>` lines indented in that item as code too.
  for (const markdown of [
    "> ~~~md\n> > ~~~\n> echo $$\n>~~~\n\n$$\na + b\n\nc\n$$\n\nDone.",
    "> - ```md\n>   > echo $$\n>\n>   Promise<string>\n>   ```\n\n$$\na + b\n\nc\n$$\n\nDone.",
    // A quote inside a list item, which holds the fence.
    "- > ~~~sh\n  > echo $$\n  > ~~~\n\n$$\na + b\n\nc\n$$\n\nDone.",
    "> ```sh\r\n> echo $$\r\n> ```\r\n\r\n$$\r\na + b\r\n\r\nc\r\n$$\r\n\r\nDone.",
  ]) {
    assert.equal(splitMarkdownBlocks(markdown).length, 3, markdown);
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(renderSplit(prefix), render(prefix), prefix);
    }
  }
});

test("leaving a blockquote ends an unclosed fence inside it", () => {
  for (const markdown of [
    "> > ~~~sh\n>> echo $$\n> outside\n\n$$\na + b\n\nc\n$$\n\nDone.",
    "> ```ts\n> Promise<string>\n\nFirst paragraph.\n\nSecond paragraph.",
    "> > ```html\n> <details>\n> <summary>more</summary>\n>\n> hidden\n>\n> </details>\n\nAfter.",
  ]) {
    for (let end = 1; end <= markdown.length; end++) {
      const prefix = markdown.slice(0, end);
      assert.deepEqual(renderSplit(prefix), render(prefix), prefix);
    }
  }
  assert.equal(splitMarkdownBlocks("> ```ts\n> Promise<string>\n\nFirst.\n\nSecond.").length, 3);
});

/** What react-markdown's `code` renderer would get for a block that parses to one fence. */
function parsedFence(markdown) {
  const nodes = render(markdown);
  if (nodes.length !== 1 || nodes[0].tagName !== "pre") return null;
  const code = nodes[0].children[0];
  const lang = (code.properties.className?.[0] ?? "").replace("language-", "").toLowerCase();
  return { lang, code: (code.children[0]?.value ?? "").replace(/\n$/, "") };
}

test("a fence-only streaming block renders straight, exactly as the parser would hand it over", () => {
  const blocks = [
    "```python\ndef a():\n    return 1\n```\n\n",
    "```Python title=x\nx = 1\n```",
    "```js\nconst a = 1;\nconst b",            // still streaming: no closing line yet
    "```js\nconst a = 1;\n",                   // a chunk that ends on a newline
    "~~~~\n```\nnested\n```\n~~~~\n",       // a longer fence holds shorter ones
    "```\n\n\nplain\n```\n",
    "```js\nx\n\n```\n",                   // a blank last line is code
    "```js\nx\n\n",                          // still open, ending on a blank line
    "```js\nx\n   ```  \t\n\n",              // an indented closing line with trailing blanks
    "````md\n```js\nx\n```\n````",          // a shorter fence inside a longer one
  ];
  for (const block of blocks) {
    const fence = parseFenceBlock(block);
    assert.ok(fence, block);
    assert.deepEqual({ lang: fence.lang, code: fence.code }, parsedFence(block), block);
  }
});

test("parseFenceBlock reports whether the closing fence line has arrived", () => {
  const closedBlocks = [
    "```mermaid\ngraph TD\nA-->B\n```",
    "```svg\n<svg/>\n```\n\n",
    "~~~~plantuml\n@startuml\nA -> B\n@enduml\n~~~~\n",
    "```mermaid\nA-->B\n   ```  \t\n",
    "````svg\n```\n````",
    "```svg\n```",
  ];
  for (const block of closedBlocks) {
    assert.equal(parseFenceBlock(block)?.closed, true, block);
  }

  const openBlocks = [
    "```mermaid\ngraph TD\nA-->B",
    "```svg\n<svg/>\n",
    "```svg\n<svg/>\n```not-closed",
    "~~~~mermaid\nA-->B\n~~~",
    "````svg\n```\n",
    "```svg",
  ];
  for (const block of openBlocks) {
    assert.equal(parseFenceBlock(block)?.closed, false, block);
  }
});

test("every streamed prefix's fence-only blocks render straight as the parser would", () => {
  let straight = 0;
  for (let end = 1; end <= DOCUMENT.length; end++) {
    for (const block of splitMarkdownBlocks(DOCUMENT.slice(0, end))) {
      const fence = parseFenceBlock(block);
      if (!fence) continue;
      straight += 1;
      assert.deepEqual({ lang: fence.lang, code: fence.code }, parsedFence(block), `block:\n${block}`);
    }
  }
  assert.ok(straight > 0);
});

test("blocks that are more than one fence go through the parser", () => {
  for (const block of ["```math\na^2\n```\n", "```Math\nx", "text\n```js\nx\n```", "```js\nx\n```\ntext after", "    ```js\n    x\n    ```", "``` js `x`\ny\n```", "```js\r\nx\r\n```\r\n", "```c\\+\\+\nx\n```", "```a&amp;b\nx"]) {
    assert.equal(parseFenceBlock(block), null, block);
  }
});

test("generated fences and every prefix of them render straight as the parser would", () => {
  let seed = 1589;
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = (items) => items[Math.floor(random() * items.length)];
  const markers = ["```", "````", "~~~", "~~~~"];
  const infos = ["", "js", "Python title=x", "\tts", "mermaid", "c\\+\\+", "a&amp;b", "js `x`"];
  const lines = ["x = 1", "", "  indented", "\tTab", "```", "````", "~~~", " ```", "   ```  \t", "    ```", "```js", "~~~ js", "``", "$$", "- item", "> quote"];
  for (let k = 0; k < 300; k++) {
    const open = pick(markers);
    const doc = [pick(["", "", " "]) + open + pick(infos)];
    for (let n = Math.floor(random() * 5); n > 0; n--) doc.push(pick(lines));
    if (random() < 0.6) doc.push(pick(["", "  "]) + (random() < 0.8 ? open : pick(markers)) + pick(["", " ", "x"]));
    let markdown = [...doc, ...pick([[], [""], ["", ""], ["text"], ["", "text"]])].join("\n");
    if (random() < 0.15) markdown = markdown.replace(/\n/g, "\r\n");
    for (let end = 1; end <= markdown.length; end++) {
      const block = markdown.slice(0, end);
      const fence = parseFenceBlock(block);
      if (fence) assert.deepEqual({ lang: fence.lang, code: fence.code }, parsedFence(block), JSON.stringify(block));
    }
  }
});
