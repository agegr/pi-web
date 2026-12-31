import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";

import { splitMarkdownMetadata } from "./frontmatter.ts";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  loadHtmlParser,
  isExternalMarkdownHref,
  markdownAppUrlTransform,
  markdownPreviewRehypePlugins,
  markdownPreviewRemarkPlugins,
  markdownRehypePlugins,
  markdownRemarkPlugins,
  markdownUserRemarkPlugins,
  markdownUrlTransform,
  normalizeDisplayMath,
  splitAutolinkLiteralsAtCjkPunctuation,
} = await jiti.import("./markdown.ts");

await loadHtmlParser();

describe("normalizeDisplayMath", () => {
  describe("single-line $$…$$", () => {
    it("splits a single-line block into three lines", () => {
      assert.equal(normalizeDisplayMath("$$a + b$$"), "$$\na + b\n$$");
    });

    it("preserves the indent of the surrounding list item", () => {
      assert.equal(
        normalizeDisplayMath("- item:\n  $$a + b$$\n- next"),
        "- item:\n  $$\n  a + b\n  $$\n- next",
      );
    });
  });

  describe("multi-line blocks with glued delimiters", () => {
    it("moves a glued opening delimiter to its own line", () => {
      const input = "$$\n\\frac{a}{b} = c\n<d$$\n\nafter";
      assert.equal(normalizeDisplayMath(input), "$$\n\\frac{a}{b} = c\n<d\n$$\n\nafter");
    });

    it("moves a glued closing delimiter to its own line", () => {
      const input = "$$\nx = y\nz = w$$\n\nafter";
      assert.equal(normalizeDisplayMath(input), "$$\nx = y\nz = w\n$$\n\nafter");
    });
  });

  describe("blocks nested in GFM list items", () => {
    it("re-indents lazy content lines of an indented bare-fence block", () => {
      const input = "- item:\n  $$\nx = y\n  $$\n- next";
      assert.equal(normalizeDisplayMath(input), "- item:\n  $$\n  x = y\n  $$\n- next");
    });

    it("re-indents partially indented content lines", () => {
      const input = "- item:\n  $$\n x = y\n  $$\n- next";
      assert.equal(normalizeDisplayMath(input), "- item:\n  $$\n  x = y\n  $$\n- next");
    });

    it("does not use a sibling list item's formula as a closing fence", () => {
      const input = "- first\n  $$x = y\n- second\n  $$z = w$$\n- third";
      assert.equal(
        normalizeDisplayMath(input),
        "- first\n  $$x = y\n- second\n  $$\n  z = w\n  $$\n- third",
      );
    });

    it("does not scan a bare fence past a sibling list item", () => {
      const input = "- first\n  $$\nx = y\n- second\n  $$z = w$$\n- third";
      assert.equal(
        normalizeDisplayMath(input),
        "- first\n  $$\nx = y\n- second\n  $$\n  z = w\n  $$\n- third",
      );
    });
  });

  describe("blocks that must stay untouched", () => {
    it("does not close a code fence on a marker followed by text", () => {
      for (const marker of ["```", "~~~"]) {
        const input = `${marker}text\n${marker}not-a-closer\n$$x + y$$\n${marker}\n\n$$z$$`;
        assert.equal(normalizeDisplayMath(input), `${marker}text\n${marker}not-a-closer\n$$x + y$$\n${marker}\n\n$$\nz\n$$`);
      }
    });
    it("leaves a top-level block with detached delimiters untouched", () => {
      const input = "$$\n\\frac{a}{b}\n$$\n\nend";
      assert.equal(normalizeDisplayMath(input), input);
    });

    it("goes on after a line that starts with a triple-backtick code span", () => {
      const source = "```npm test``` runs it.\n\nThen \\(a + b\\) and\n\n\\[\nc = d\n\\]";
      assert.equal(normalizeDisplayMath(source), "```npm test``` runs it.\n\nThen $a + b$ and\n\n$$\nc = d\n$$");
      // Such a line inside a fence is code, and closes nothing.
      const inside = "```\n```x```\n\\(a\\)\n```\n\\(b\\)";
      assert.equal(normalizeDisplayMath(inside), "```\n```x```\n\\(a\\)\n```\n$b$");
    });

    it("reads a code fence that opens on a list marker's line", () => {
      for (const [open, indent] of [["- ", "  "], ["1. ", "   "], ["10. ", "    "], ["- 1. ", "     "], ["  * ", "    "]]) {
        const code = `${open}\`\`\`tex\n${indent}\\(a\\)\n\n${indent}\\[ b \\]\n${indent}\`\`\`\n`;
        assert.equal(normalizeDisplayMath(`${code}\nThen \\(c\\)`), `${code}\nThen $c$`, open);
        // Never closed: it ends with its item.
        const unclosed = `${open}\`\`\`tex\n${indent}\\(a\\)\n`;
        assert.equal(normalizeDisplayMath(`${unclosed}\nThen \\(c\\)`), `${unclosed}\nThen $c$`, open);
      }
    });

    it("reads a line of spaced list markers in linear time", () => {
      const source = `${"*   ".repeat(16)}*\n\nThen \\(c\\)`;
      const started = performance.now();
      assert.equal(normalizeDisplayMath(source), source.replace("\\(c\\)", "$c$"));
      assert.ok(performance.now() - started < 200);
    });

    it("leaves content inside fenced code blocks untouched", () => {
      const input = "```\n$$ not math $$\n$$\n```\n\nreal $$x = 1$$ end";
      const normalized = normalizeDisplayMath(input);
      assert.ok(normalized.includes("```\n$$ not math $$\n$$\n```"));
      // every `$$` is preserved: 3 inside the fence + 2 in inline math
      assert.equal(normalized.match(/\$\$/g)?.length, 5);
    });

    it("leaves inline math and plain prose untouched", () => {
      const input = "text $x = 1$ and $$a + b$$ more";
      assert.equal(normalizeDisplayMath(input), input);
    });

    it("does not treat a glued opener with mid-line $$ as a block", () => {
      const input = "$$x$$ and text";
      assert.equal(normalizeDisplayMath(input), input);
    });
  });

  describe("\\[ … \\] blocks", () => {
    it("normalizes single-line brackets", () => {
      assert.equal(normalizeDisplayMath("\\[a + b\\]"), "$$\na + b\n$$");
    });

    it("keeps content indented when nested in a list item", () => {
      assert.equal(
        normalizeDisplayMath("- item:\n  \\[a + b\\]\n- next"),
        "- item:\n  $$\n  a + b\n  $$\n- next",
      );
    });

    it("normalizes multi-line brackets without double-indenting", () => {
      assert.equal(
        normalizeDisplayMath("- item:\n  \\[\n  x = y\n  \\]\n- next"),
        "- item:\n  $$\n  x = y\n  $$\n- next",
      );
    });
  });

  describe("loose [ … ] formula blocks", () => {
    it("normalizes model-emitted bracket-only formula lines", () => {
      assert.equal(
        normalizeDisplayMath("[ C(x) = \\frac{2}{T(T-1)} \\sum_{i<j} S(\\hat{y}^{(i)}, \\hat{y}^{(j)}) ]"),
        "$$\nC(x) = \\frac{2}{T(T-1)} \\sum_{i<j} S(\\hat{y}^{(i)}, \\hat{y}^{(j)})\n$$",
      );
    });

    it("leaves ambiguous bracket-only Markdown untouched", () => {
      for (const input of [
        "[普通说明文字]",
        "[See note (important)]",
        "[status=ready]",
        "[yes/no]",
        "[API_v2]\n\n[API_v2]: https://example.com/docs",
        "[C:\\Users\\alex]",
        "[\\\\server\\share]",
        "[https://example.com/\\alpha]",
      ]) {
        assert.equal(normalizeDisplayMath(input), input);
      }
    });
  });

  describe("raw HTML code tags", () => {
    it("leaves content inside a raw <pre> untouched until it closes", () => {
      assert.equal(normalizeDisplayMath("<pre>\n\\(x\\)\n</pre>\n\\(y\\)"), "<pre>\n\\(x\\)\n</pre>\n$y$");
    });

    it("does not take a tag named in inline code for an open raw tag", () => {
      for (const tag of ["<pre>", "<code>", "<script>", "<style>"]) {
        assert.equal(
          normalizeDisplayMath(`Wrap it in \`${tag}\` tags.\n\n\\[\nx^2\n\\]\n\nand \\(y\\) here`),
          `Wrap it in \`${tag}\` tags.\n\n$$\nx^2\n$$\n\nand $y$ here`,
          tag,
        );
      }
      assert.equal(normalizeDisplayMath("``<pre>`` then <pre>\n\\(x\\)\n</pre>"), "``<pre>`` then <pre>\n\\(x\\)\n</pre>");
    });

    it("closes a raw tag on its own line even where backticks surround the closing tag", () => {
      assert.equal(normalizeDisplayMath("<pre>x `</pre>`\n\\(y\\)"), "<pre>x `</pre>`\n$y$");
    });
  });

  // Safari before 16.4 cannot parse RegExp lookbehind, and a literal it cannot
  // parse fails the whole chunk, leaving iOS 16.2 on a blank page (#753). The
  // inline rewrites now run without lookbehind; the lookbehind versions they
  // replaced stay here, where Node parses them, as the reference behavior.
  describe("inline rewrites without lookbehind", () => {
    function referenceEscapedInlineCode(line) {
      return line.replace(/(?<![\\`])`((?:[^`\n]|\\`)+?)(?<![\\`])`(?!`)/g, (match, content) => {
        const code = content.replace(/\\`/g, "`");
        if (code === content) return match;
        const marker = "`".repeat(Math.max(...(code.match(/`+/g)?.map((run) => run.length) ?? [0])) + 1);
        return `${marker}${code}${marker}`;
      });
    }

    function referenceInlineLatexMath(line) {
      return line.replace(/(?<!\\)\\\(([^`\r\n$]+?)(?<!\\)\\\)/g, (match, math) =>
        math.trim() ? `$${math}$` : match,
      );
    }

    // Deterministic lines over a small alphabet, so every escape and delimiter
    // combination shows up many times. The leading "a" keeps a line away from
    // the block-level branches (fences, indented code, `$$` and `\[` openers).
    function* randomLines(alphabet, count) {
      let seed = 753;
      const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
      for (let i = 0; i < count; i++) {
        let line = "a";
        const length = Math.floor(next() * 24);
        for (let j = 0; j < length; j++) line += alphabet[Math.floor(next() * alphabet.length)];
        yield line;
      }
    }

    it("rewrites escaped backticks inside inline code", () => {
      assert.equal(normalizeDisplayMath("run `a\\`b` now"), "run ``a`b`` now");
      assert.equal(normalizeDisplayMath("keep \\`a\\`b` as is"), "keep \\`a\\`b` as is");
    });

    it("converts \\( … \\) unless the opening delimiter is escaped", () => {
      assert.equal(normalizeDisplayMath("the \\(x^2\\) term"), "the $x^2$ term");
      assert.equal(normalizeDisplayMath("x \\(a\\), \\(b\\)"), "x $a$, $b$");
      assert.equal(normalizeDisplayMath("keep \\\\(x\\\\) literal"), "keep \\\\(x\\\\) literal");
      // A skipped escaped opener must not swallow a real pair that starts inside it.
      assert.equal(normalizeDisplayMath("x \\\\(a \\(b\\)"), "x \\\\(a $b$");
    });

    it("normalizes math on either side of inline code, not in the example", () => {
      assert.equal(normalizeDisplayMath("Use `loss` for \\(x^2\\)."), "Use `loss` for $x^2$.");
      assert.equal(normalizeDisplayMath("计算 \\(x\\)，存入 `result`。"), "计算 $x$，存入 `result`。");
      assert.equal(normalizeDisplayMath("\\(a\\) `\\(b\\)` \\(c\\) ``a`\\(d\\)`` \\(e\\)"),
        "$a$ `\\(b\\)` $c$ ``a`\\(d\\)`` $e$");
    });

    it("protects a continued span, escaped delimiters and link destinations on mixed lines", () => {
      assert.equal(normalizeDisplayMath("\\(a\\) `start \\(b\\)\n\\(c\\) end` \\(d\\)"), "$a$ `start \\(b\\)\n\\(c\\) end` $d$");
      assert.equal(normalizeDisplayMath("`x` [file](foo\\(bar\\)) \\\\(a\\) \\(b\\)"), "`x` [file](foo\\(bar\\)) \\\\(a\\) $b$");
    });

    it("does not mistake a map's colon inside inline math for a Windows drive", () => {
      assert.equal(
        normalizeDisplayMath(String.raw`Let \(F:\Sigma\to S^3\) be a minimal immersion, with \(x\in\Sigma\).`),
        String.raw`Let $F:\Sigma\to S^3$ be a minimal immersion, with $x\in\Sigma$.`,
      );
    });

    it("still leaves actual Windows paths and their parenthesized segments alone", () => {
      for (const input of [
        String.raw`C:\Users\alice`,
        String.raw`Open C:\(draft\)\report.txt`,
        String.raw`Open C:\Users\alice\(draft\)\report.txt`,
        String.raw`Open C:\Program Files\(draft\)\report.txt`,
        String.raw`Open C:\Users\alice\(draft\)\report.txt, with \(F:\Sigma\to S^3\).`,
      ]) assert.equal(normalizeDisplayMath(input), input);
    });

    it("converts \\( … \\) on lines that also contain Markdown links", () => {
      assert.equal(
        normalizeDisplayMath("See [reference](test.md) for \\(x^2 + y^2 = z^2\\)."),
        "See [reference](test.md) for $x^2 + y^2 = z^2$.",
      );
      assert.equal(
        normalizeDisplayMath("\\(x\\) and [link](test.md) and \\(y\\)."),
        "$x$ and [link](test.md) and $y$.",
      );
      assert.equal(
        normalizeDisplayMath("[A](a.md) and [B](b.md) with \\(x+y\\)."),
        "[A](a.md) and [B](b.md) with $x+y$.",
      );
      assert.equal(
        normalizeDisplayMath("[Link](https://example.com) and \\(x^2\\)."),
        "[Link](https://example.com) and $x^2$.",
      );
    });

    it("leaves math-like escapes inside link destinations, URLs and raw HTML untouched", () => {
      assert.equal(
        normalizeDisplayMath(String.raw`[label](foo\(bar\)) and \(x^2\)`),
        String.raw`[label](foo\(bar\)) and $x^2$`,
      );
      assert.equal(
        normalizeDisplayMath(String.raw`https://example.com/\(x\) and \(y^2\)`),
        String.raw`https://example.com/\(x\) and $y^2$`,
      );
      assert.equal(
        normalizeDisplayMath(String.raw`<span title="\(x\)">\(y^2\)</span>`),
        String.raw`<span title="\(x\)">$y^2$</span>`,
      );
    });

    it("converts \\( … \\) inside a parenthesis that is no link destination", () => {
      assert.equal(
        normalizeDisplayMath(String.raw`On [0, 1] (where \(x>0\)) it holds`),
        "On [0, 1] (where $x>0$) it holds",
      );
      assert.equal(normalizeDisplayMath(String.raw`a[0](never closed, \(x\)`), "a[0](never closed, $x$");
    });

    it("reads a line of many unclosed brackets once", () => {
      const line = `${"](".repeat(40000)} \\(x\\)`;
      const start = performance.now();
      assert.ok(normalizeDisplayMath(line).endsWith("$x$"));
      assert.ok(performance.now() - start < 1000);
    });

    it("matches the lookbehind escaped-inline-code rewrite", () => {
      for (const line of randomLines(["a", " ", "`", "\\", "x"], 20000)) {
        assert.equal(normalizeDisplayMath(line), referenceEscapedInlineCode(line), JSON.stringify(line));
      }
    });

    it("matches the lookbehind \\( … \\) rewrite", () => {
      for (const line of randomLines(["a", " ", "\\", "(", ")", "$", "x"], 20000)) {
        assert.equal(normalizeDisplayMath(line), referenceInlineLatexMath(line), JSON.stringify(line));
      }
    });
  });
});

describe("normalizeDisplayMath in blockquotes", () => {
  it("preserves math examples in quoted fences and resumes after the closing marker", () => {
    for (const marker of ["~~~", "```"]) {
      const code = [`> ${marker}text`, "> \\[x+y\\]", ">", `> > ${marker}`, "> \\(a\\)", `>${marker}`].join("\n");
      assert.equal(normalizeDisplayMath(`${code}\n> \\(b\\)`), `${code}\n> $b$`);
    }
  });

  it("ends an unclosed fence when leaving its nested quote", () => {
    const code = "> > ~~~tex\n>> \\[x+y\\]";
    assert.equal(normalizeDisplayMath(`${code}\n> \\(z\\)`), `${code}\n> $z$`);
  });

  it("splits bracket display math on one line", () => {
    assert.equal(normalizeDisplayMath("> \\[x^2\\]"), "> $$\n> x^2\n> $$");
  });

  it("keeps the blockquote prefix on a multi-line block", () => {
    const input = "> Inline math works: \\(x^2\\).\n>\n> Display math does not:\n> \\[\n> \\sup_i\\|dG_i\\|_{h_\\lambda}\\to0.\n> \\]";
    const expected = "> Inline math works: $x^2$.\n>\n> Display math does not:\n> $$\n> \\sup_i\\|dG_i\\|_{h_\\lambda}\\to0.\n> $$";

    assert.equal(normalizeDisplayMath(input), expected);
  });

  it("keeps nested blockquote markers", () => {
    assert.equal(normalizeDisplayMath("> > \\[a+b\\]"), "> > $$\n> > a+b\n> > $$");
  });

  function parseMarkdownAst(markdown) {
    let captured;
    const capture = () => (tree) => { captured = tree; };
    renderToStaticMarkup(createElement(ReactMarkdown, {
      remarkPlugins: [...markdownRemarkPlugins, capture],
      rehypePlugins: markdownRehypePlugins,
    }, normalizeDisplayMath(markdown)));
    return captured;
  }

  it("splits single-line $$ display math in a blockquote so remark-math parses display math", () => {
    const input = "> $$E = mc^2$$";
    assert.equal(normalizeDisplayMath(input), "> $$\n> E = mc^2\n> $$");
    const tree = parseMarkdownAst(input);
    const quote = tree.children[0];
    assert.equal(quote.type, "blockquote");
    assert.equal(quote.children.length, 1);
    assert.equal(quote.children[0].type, "math");
    assert.equal(quote.children[0].value, "E = mc^2");
  });

  it("normalizes glued multi-line $$ display math in a blockquote without dropping lines or swallowing prose", () => {
    const input = "> $$x = 1\n> y = 2$$\n>\n> Next paragraph";
    assert.equal(normalizeDisplayMath(input), "> $$\n> x = 1\n> y = 2\n> $$\n>\n> Next paragraph");
    const tree = parseMarkdownAst(input);
    const quote = tree.children[0];
    assert.equal(quote.type, "blockquote");
    assert.equal(quote.children.length, 2);
    assert.equal(quote.children[0].type, "math");
    assert.equal(quote.children[0].value, "x = 1\ny = 2");
    assert.equal(quote.children[1].type, "paragraph");
    assert.equal(quote.children[1].children[0].value, "Next paragraph");
  });

  it("normalizes bare-open $$ with glued closing delimiter in a blockquote", () => {
    const input = "> $$\n> x = 1\n> y = 2$$\n>\n> Next paragraph";
    assert.equal(normalizeDisplayMath(input), "> $$\n> x = 1\n> y = 2\n> $$\n>\n> Next paragraph");
    const tree = parseMarkdownAst(input);
    const quote = tree.children[0];
    assert.equal(quote.type, "blockquote");
    assert.equal(quote.children.length, 2);
    assert.equal(quote.children[0].type, "math");
    assert.equal(quote.children[0].value, "x = 1\ny = 2");
    assert.equal(quote.children[1].type, "paragraph");
    assert.equal(quote.children[1].children[0].value, "Next paragraph");
  });

  it("keeps blank quoted lines inside a glued multi-line $$ block", () => {
    const input = "> $$x = 1\n>\n> y = 2$$\n>\n> After";
    assert.equal(normalizeDisplayMath(input), "> $$\n> x = 1\n>\n> y = 2\n> $$\n>\n> After");
  });

  it("normalizes nested blockquote $$ display math", () => {
    const input = "> > $$x = 1\n> > y = 2$$";
    assert.equal(normalizeDisplayMath(input), "> > $$\n> > x = 1\n> > y = 2\n> > $$");
    const tree = parseMarkdownAst(input);
    const innerQuote = tree.children[0].children[0];
    assert.equal(innerQuote.type, "blockquote");
    assert.equal(innerQuote.children[0].type, "math");
    assert.equal(innerQuote.children[0].value, "x = 1\ny = 2");
  });

  it("re-indents lazy content lines of an indented $$ block inside a quoted list item", () => {
    const input = "> - item:\n>   $$\n> x = 1\n>   $$\n> - next";
    assert.equal(normalizeDisplayMath(input), "> - item:\n>   $$\n>   x = 1\n>   $$\n> - next");
  });

  it("stops scanning an unclosed quoted $$ block when leaving the blockquote", () => {
    const input = "> $$x = 1\n> still text\n\ny = 2$$\n\n$$z = 3$$";
    assert.equal(normalizeDisplayMath(input), "> $$x = 1\n> still text\n\ny = 2$$\n\n$$\nz = 3\n$$");

    const adjacent = "> $$x = 1\n> still text\ny = 2$$";
    assert.equal(normalizeDisplayMath(adjacent), adjacent);
  });

  it("does not pair quoted $$ delimiters across headings, code fences, or deeper quotes", () => {
    for (const boundary of ["> # Heading", "> ```tex", "> > nested"]) {
      const input = `> $$x = 1\n${boundary}\n> y = 2$$`;
      assert.equal(normalizeDisplayMath(input), input, boundary);
    }
  });

  it("closes a glued $$ block across a rule line, as remark-math would swallow the rest", () => {
    // Left alone, `$$x = 1` opens a math fence that runs to the end of the
    // container, so pairing it keeps the text after the closing `$$` as prose.
    assert.equal(normalizeDisplayMath("$$x = 1\n---\ny = 2$$"), "$$\nx = 1\n---\ny = 2\n$$");
    assert.equal(normalizeDisplayMath("> $$x = 1\n> ***\n> y = 2$$"), "> $$\n> x = 1\n> ***\n> y = 2\n> $$");
  });

  it("keeps unmatched $$ caches separate across blockquote depths", () => {
    const input = "> $$unclosed\n> text\n> > $$a = 1\n> > b = 2$$\n\n$$c = 3\nd = 4$$";
    assert.equal(
      normalizeDisplayMath(input),
      "> $$unclosed\n> text\n> > $$\n> > a = 1\n> > b = 2\n> > $$\n\n$$\nc = 3\nd = 4\n$$",
    );
  });

  it("leaves $$ display math inside quoted fenced code blocks untouched", () => {
    for (const marker of ["```", "~~~"]) {
      const code = [
        `> ${marker}tex`,
        "> $$E = mc^2$$",
        "> $$x = 1",
        "> y = 2$$",
        `> ${marker}`,
      ].join("\n");
      assert.equal(normalizeDisplayMath(`${code}\n> $$a + b$$`), `${code}\n> $$\n> a + b\n> $$`, marker);
    }
  });

  it("leaves $$ display math inside fences nested in interleaved list and quote containers untouched", () => {
    const sqlInListQuote = "- > ~~~sql\n  > SELECT\n  > $$hello$$\n  > ;\n  > ~~~";
    assert.equal(normalizeDisplayMath(sqlInListQuote), sqlInListQuote);
    assert.equal(
      normalizeDisplayMath(`${sqlInListQuote}\n  > $$a + b$$`),
      `${sqlInListQuote}\n  > $$\n  > a + b\n  > $$`,
    );

    const ast = parseMarkdownAst(sqlInListQuote);
    const codeNode = ast.children[0].children[0].children[0].children[0];
    assert.equal(codeNode.type, "code");
    assert.equal(codeNode.lang, "sql");
    assert.equal(codeNode.value, "SELECT\n$$hello$$\n;");

    // Deeper interleaved containers (`> - > ~~~` and `1. > > ~~~`)
    for (const [open, cont] of [
      ["> - > ~~~sql", ">   > "],
      ["1. > > ~~~sql", "   > > "],
      ["- > ```sql", "  > "],
    ]) {
      const block = `${open}\n${cont}SELECT\n${cont}$$hello$$\n${cont};\n${cont}${open.slice(-6, -3)}`;
      assert.equal(normalizeDisplayMath(block), block, open);
    }

    // Leaving the list item or the inner quote closes an unclosed fence
    const unclosedExitQuote = "- > ~~~sql\n  > $$hello$$\n\n> $$a + b$$";
    assert.equal(normalizeDisplayMath(unclosedExitQuote), "- > ~~~sql\n  > $$hello$$\n\n> $$\n> a + b\n> $$");

    const unclosedExitList = "- > ~~~sql\n  > $$hello$$\n> $$a + b$$";
    assert.equal(normalizeDisplayMath(unclosedExitList), "- > ~~~sql\n  > $$hello$$\n> $$\n> a + b\n> $$");
  });
});

describe("splitAutolinkLiteralsAtCjkPunctuation", () => {
  /** 构造一个 autolink literal：raw 源码就等于它的文字 */
  function autolink(text, url = text) {
    return {
      type: "link",
      url,
      title: null,
      children: [{ type: "text", value: text }],
      position: {
        start: { line: 1, column: 1, offset: 0 },
        end: { line: 1, column: 1 + text.length, offset: text.length },
      },
    };
  }

  function treeWith(node) {
    return { type: "root", children: [{ type: "paragraph", children: [node] }] };
  }

  function run(source, node) {
    const tree = treeWith(node);
    splitAutolinkLiteralsAtCjkPunctuation(tree, source);
    return tree.children[0].children;
  }

  it("splits the literal at the first CJK punctuation and fixes the url", () => {
    const source = "https://a.com，见这里";
    const [link, text] = run(source, autolink(source));

    assert.equal(link.url, "https://a.com");
    assert.equal(link.children[0].value, "https://a.com");
    assert.equal(text.type, "text");
    assert.equal(text.value, "，见这里");
  });

  it("keeps the url prefix for www. and mailto: literals", () => {
    const www = run("www.example.com，后面", autolink("www.example.com，后面", "http://www.example.com，后面"));
    assert.equal(www[0].url, "http://www.example.com");
    assert.equal(www[1].value, "，后面");

    const mail = run("me@example.com：说明", autolink("me@example.com：说明", "mailto:me@example.com：说明"));
    assert.equal(mail[0].url, "mailto:me@example.com");
    assert.equal(mail[1].value, "：说明");
  });

  it("strips a trailing CJK full stop", () => {
    const [link, text] = run("https://a.com/x。", autolink("https://a.com/x。"));
    assert.equal(link.url, "https://a.com/x");
    assert.equal(text.value, "。");
  });

  it("leaves genuine CJK paths alone (ideographs are not boundaries)", () => {
    const source = "https://zh.wikipedia.org/wiki/中文条目";
    const [link, ...rest] = run(source, autolink(source));

    assert.equal(link.url, source);
    assert.equal(link.children[0].value, source);
    assert.equal(rest.length, 0);
  });

  it("leaves query strings and ASCII punctuation handling untouched", () => {
    for (const source of [
      "https://a.com/p?a=1&b=2",
      "https://a.com/a%20b?q=x+y",
      "https://a.com/~user/",
    ]) {
      const [link, ...rest] = run(source, autolink(source));
      assert.equal(link.url, source);
      assert.equal(rest.length, 0);
    }
  });

  it("does not touch an explicit [text](url) link whose text equals its url", () => {
    const url = "https://a.com，见这里";
    const node = autolink(url);
    // 显式链接的 raw 源码是 [text](url)，不是 text 本身
    node.position.end = { line: 1, column: 1 + url.length + 2 + 2, offset: url.length + 4 };
    const [link, ...rest] = run(`[${url}](${url})`, node);

    assert.equal(link.url, url);
    assert.equal(link.children[0].value, url);
    assert.equal(rest.length, 0);
  });

  it("ignores a literal that starts with punctuation, and one with no position", () => {
    const leading = run("，后面", autolink("，后面"));
    assert.equal(leading.length, 1);
    assert.equal(leading[0].url, "，后面");

    const bare = autolink("https://a.com，后面");
    delete bare.position;
    const noPosition = run("https://a.com，后面", bare);
    assert.equal(noPosition.length, 1);
  });

  it("splits links nested inside other blocks", () => {
    const source = "https://a.com，后面";
    const tree = {
      type: "root",
      children: [
        {
          type: "listItem",
          children: [{ type: "paragraph", children: [autolink(source)] }],
        },
      ],
    };
    splitAutolinkLiteralsAtCjkPunctuation(tree, source);

    const paragraph = tree.children[0].children[0];
    assert.equal(paragraph.children[0].url, "https://a.com");
    assert.equal(paragraph.children[1].value, "，后面");
  });
});

describe("Windows drive links through the complete Markdown pipeline", () => {
  const pipelines = [
    ["chat", markdownRemarkPlugins, markdownRehypePlugins],
    ["user", markdownUserRemarkPlugins, markdownRehypePlugins],
    ["preview", markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins],
  ];
  function render(markdown, remarkPlugins, rehypePlugins, urlTransform = markdownUrlTransform) {
    return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins, rehypePlugins, urlTransform }, markdown));
  }

  it("normalizes drive links and reference definitions before URL filtering", () => {
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      for (const url of ["C:/reports/REPORT.md", "/C:/reports/REPORT.md", "d:/报告 one%20%2520.md:12:3#片段"]) {
        const normalized = `file:///${url.replace(/^\//, "")}`;
        const expected = render(`[open](<${normalized}>)`, remarkPlugins, rehypePlugins);
        assert.equal(render(`[open](<${url}>)`, remarkPlugins, rehypePlugins), expected, `${name}: ${url}`);
        assert.equal(render(`[open][report]\n\n[report]: <${url}>`, remarkPlugins, rehypePlugins), expected, `${name}: reference ${url}`);
        assert.match(expected, /href="file:\/\/\//);
        assert.equal(render(`[open](<${url}>)`, remarkPlugins, rehypePlugins, markdownAppUrlTransform), "<p><a>open</a></p>");
      }
    }
  });

  it("changes only drive link URLs, preserving their raw suffix bytes", () => {
    let captured;
    const source = '[open](<C:/报告 one%20%2520.md:12:3#片段>)\n\n[ref]: /D:/reference.md:4#anchor\n\n![image](C:/image.png)\n\n`[code](C:/code.md)`\n\n```text\n[code](C:/fenced.md)\n```\n\n<a href="C:/raw.md">raw</a>';
    const capture = () => (tree) => { captured = tree; };
    render(source, [...markdownRemarkPlugins, capture], markdownRehypePlugins);
    const nodes = [];
    const walk = (node) => { nodes.push(node); node.children?.forEach(walk); };
    walk(captured);
    assert.equal(nodes.find((node) => node.type === "link").url, "file:///C:/报告 one%20%2520.md:12:3#片段");
    assert.equal(nodes.find((node) => node.type === "definition").url, "file:///D:/reference.md:4#anchor");
    assert.equal(nodes.find((node) => node.type === "image").url, "file:///C:/image.png");
    assert.equal(nodes.find((node) => node.type === "inlineCode").value, "[code](C:/code.md)");
    assert.equal(nodes.find((node) => node.type === "code").value, "[code](C:/fenced.md)");
    assert.deepEqual(nodes.filter((node) => node.type === "html").map((node) => node.value), ['<a href="C:/raw.md">', "</a>"]);
  });

  it("preserves other URLs and keeps dangerous or disguised schemes inert", () => {
    for (const [, remarkPlugins, rehypePlugins] of pipelines) {
      for (const url of ["/home/me/report.md:12#x", "docs/report.md", "file:///C:/report.md", "https://example.com/report.md", "//host/path", "C:relative.md", "C:\\reports\\REPORT.md"]) {
        let actual;
        const capture = () => (tree) => { actual = tree.children[0].children[0].url; };
        render(`[open](<${url}>)`, [...remarkPlugins, capture], rehypePlugins);
        assert.equal(actual, url);
      }
      const unsafe = render('[js](javascript:alert%281%29) [data](data:text/html,bad) [vb](vbscript:bad) <a href="jav&#x61;script:alert(1)" onclick="alert(1)">raw</a> <a href="java&#x09;script:alert(1)">tab</a> <a href="C:/raw.md">drive HTML</a> <script>alert(1)</script> <img src="javascript:alert(1)"> <img src="C:/raw.png">', remarkPlugins, rehypePlugins);
      assert.doesNotMatch(unsafe, /(?:href|src)="(?:javascript:|data:|vbscript:|C:|file:)|onclick="|<script/i);
    }
  });

  it("gives drive-letter images a file: source with or without an in-app file handler (#2159)", () => {
    for (const [name, remarkPlugins, rehypePlugins] of pipelines) {
      for (const urlTransform of [markdownUrlTransform, markdownAppUrlTransform]) {
        for (const url of ["D:/repro/image.png", "/D:/repro/image.png"]) {
          const html = render(`![shot](<${url}>)`, remarkPlugins, rehypePlugins, urlTransform);
          assert.match(html, /<img src="file:\/\/\/D:\/repro\/image\.png" alt="shot"\/>/, `${name}: ${url}`);
        }
        // Only an image keeps a file: URL without the in-app handler.
        const link = render("[open](<D:/repro/a.md>)", remarkPlugins, rehypePlugins, urlTransform);
        if (urlTransform === markdownAppUrlTransform) assert.equal(link, "<p><a>open</a></p>");
        assert.doesNotMatch(render('![x](javascript:alert%281%29) <img src="data:text/html,bad">', remarkPlugins, rehypePlugins, urlTransform), /src="(?:javascript|data):/);
      }
    }
  });
});

describe("app link schemes (#1108)", () => {
  const pipelines = [
    ["chat", markdownRemarkPlugins, markdownRehypePlugins],
    ["file preview", markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins],
  ];
  const transforms = [
    ["with an in-app file handler", markdownUrlTransform],
    ["without one", markdownAppUrlTransform],
  ];
  function hrefs(markdown) {
    return pipelines.flatMap(([, remarkPlugins, rehypePlugins]) => transforms.map(([, urlTransform]) => {
      const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins, rehypePlugins, urlTransform }, markdown));
      return [...html.matchAll(/<a([^>]*)>/g)].map((match) => /href="([^"]*)"/.exec(match[1])?.[1] ?? null);
    }));
  }

  it("keeps links to the listed desktop apps in chat and file previews", () => {
    for (const url of [
      "obsidian://open?vault=notes&amp;file=today",
      "vscode://file/home/me/project/src/app.ts:12",
      "vscode-insiders://file/home/me/a.ts",
      "zoommtg://zoom.us/join?confno=123",
      "msteams:/l/meetup-join/abc",
    ]) {
      const markdown = `[open](${url.replace("&amp;", "&")}) and <a href="${url}">raw</a>`;
      for (const found of hrefs(markdown)) assert.deepEqual(found, [url, url], url);
    }
  });

  it("drops script-capable, OS-handler and unknown schemes", () => {
    for (const url of [
      "javascript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "blob:https://example.com/id",
      "ms-msdt:/id PCWDiagnostic",
      "search-ms:query=x&crumb=location:\\\\host\\share",
      "intent://scan/#Intent;scheme=zxing;end",
      "unknown-app://x",
      " obsidian://open",
    ]) {
      for (const found of hrefs(`[open](<${url}>)`)) assert.deepEqual(found, [null], url);
    }
  });

  it("keeps file: links only for renderers that open local files", () => {
    assert.equal(markdownUrlTransform("file:///home/me/a.md"), "file:///home/me/a.md");
    assert.equal(markdownAppUrlTransform("file:///home/me/a.md"), undefined);
    assert.equal(markdownAppUrlTransform("https://example.com"), "https://example.com");
    assert.equal(markdownAppUrlTransform("docs/a.md#intro"), "docs/a.md#intro");
  });

  it("keeps a bare file name with a line suffix for renderers that open local files", () => {
    // `README.md:10` reads as the scheme `README.md:`, which react-markdown's
    // filter empties; a path with a folder (`src/app.ts:42`) never did.
    for (const href of ["README.md:10", "AppShell.tsx:42:7", "app.ts:10-20"]) {
      assert.equal(markdownUrlTransform(href), href);
      assert.equal(markdownAppUrlTransform(href), undefined);
    }
    assert.equal(markdownUrlTransform("example.app:open"), undefined);
  });

  it("lets a bare file name with a line suffix through the sanitizer to the URL filter", () => {
    // rehype-sanitize reads `app.ts:` as an unknown scheme; only the URL filter
    // knows whether the renderer opens local files. Order: chat with, chat
    // without, file preview with, file preview without a file handler.
    for (const href of ["app.ts:42", "README.md:10", "AppShell.tsx:42:7", "app.ts:10-20", "a.ts:1#x"]) {
      for (const markdown of [`[open](${href})`, `<a href="${href}">open</a>`]) {
        assert.deepEqual(hrefs(markdown), [[href], [null], [href], [null]], markdown);
      }
    }
    // The prefix that carries it through the sanitizer unwraps nothing else.
    const wrapped = "file:bare-file-line:javascript:alert(1)";
    assert.deepEqual(hrefs(`[open](${wrapped})`), [[wrapped], [null], [wrapped], [null]]);
    assert.deepEqual(hrefs("[open](javascript:alert(1)) [open](example.app:open)"), Array(4).fill([null, null]));
  });

  it("keeps the same bare file links that resolveLocalFileHref() opens", async () => {
    const { isBareFileLineHref } = await import("./file-links.ts");
    for (const href of ["README.md:10", "a.ts:1:2", "a.ts:1-9", "a.ts:1#x", "a.ts:", "a:1", "a.ts:1/b", "x.y:z", "a b.ts:1"]) {
      assert.equal(markdownUrlTransform(href) === href, isBareFileLineHref(href), href);
    }
  });

  it("does not load images from app schemes", () => {
    for (const [, remarkPlugins, rehypePlugins] of pipelines) {
      const html = renderToStaticMarkup(createElement(ReactMarkdown, {
        remarkPlugins,
        rehypePlugins,
        urlTransform: markdownUrlTransform,
      }, "![x](obsidian://open?vault=notes)"));
      assert.doesNotMatch(html, /obsidian:/);
    }
  });

  it("tells links that leave the page from in-page and relative ones", () => {
    for (const href of ["https://example.com", "mailto:a@example.com", "obsidian://open", "//example.com/x"]) {
      assert.equal(isExternalMarkdownHref(href), true, href);
    }
    for (const href of [undefined, "", "#intro", "docs/a.md", "/abs/path.md", "?q=1"]) {
      assert.equal(isExternalMarkdownHref(href), false, String(href));
    }
  });
});

describe("a leading --- block (#2011)", () => {
  const reply = "---\n\n## Hidden\n\ntext\n\n---\n\nrest";
  function render(markdown, remarkPlugins, rehypePlugins) {
    return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins, rehypePlugins }, markdown));
  }

  it("is a rule in chat, keeping what follows it, as pi's TUI shows it", () => {
    for (const [name, remarkPlugins] of [["chat", markdownRemarkPlugins], ["user", markdownUserRemarkPlugins]]) {
      const html = render(reply, remarkPlugins, markdownRehypePlugins);
      assert.match(html, /^<hr\/>/, name);
      assert.match(html, /<h2[^>]*>Hidden<\/h2>/, name);
      assert.match(html, /<p>text<\/p>/, name);
      assert.match(html, /<p>rest<\/p>/, name);
    }
  });

  it("renders a file's block as written unless it is metadata", () => {
    const preview = (markdown) => {
      const { data, body } = splitMarkdownMetadata(markdown);
      return { data, html: render(body, markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins) };
    };

    const text = preview(reply);
    assert.equal(text.data, null);
    assert.match(text.html, /^<hr\/>[\s\S]*<h2[^>]*>Hidden<\/h2>[\s\S]*<p>text<\/p>[\s\S]*<p>rest<\/p>/);

    const metadata = preview("---\ntitle: x\n---\n\n# Body");
    assert.deepEqual(metadata.data, { title: "x" });
    assert.doesNotMatch(metadata.html, /<hr|title: x|<h2/);
    assert.match(metadata.html, /<h1[^>]*>Body<\/h1>/);
  });
});

it("raw HTML in the text keeps the blank line a fence starts with", () => {
  const fence = "```js\n\nfoo();\n```";
  for (const [remarkPlugins, rehypePlugins] of [
    [markdownRemarkPlugins, markdownRehypePlugins],
    [markdownPreviewRemarkPlugins, markdownPreviewRehypePlugins],
  ]) {
    const codes = (text) => {
      const html = renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins, rehypePlugins }, text));
      return [...html.matchAll(/<code[^>]*>([^]*?)<\/code>/g)].map((match) => match[1]);
    };
    assert.deepEqual(codes(fence), ["\nfoo();\n"]);
    assert.deepEqual(codes(`<b>x</b>\n\n${fence}`), ["\nfoo();\n"]);
    assert.deepEqual(codes(`<details>\n\n- item\n\n  ${fence.replaceAll("\n", "\n  ")}\n\n</details>`), ["\nfoo();\n"]);
    assert.deepEqual(codes("<b>x</b>\n\n```\n\n\nfoo\n```\n\n```\nbar\n```"), ["\n\nfoo\n", "bar\n"]);
    assert.deepEqual(codes("<pre><code>\nraw\n</code></pre>"), ["\nraw\n"]);
  }
});

// parse5 before 8.1.1 threw a RangeError here (GHSA-wp8c-jm64-5g84).
it("raw HTML holding two lone low surrogates renders", () => {
  const html = renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: markdownRemarkPlugins,
    rehypePlugins: markdownRehypePlugins,
  }, "<b title=\"\udc00\udc00\">x</b> <!-- \udc00\udc00 --> y"));
  assert.match(html, />x<\/b>/);
});
