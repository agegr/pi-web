"use client";

import { memo, type ReactNode } from "react";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import { useHighlightTurn } from "@/hooks/usePrismLanguages";
import { useTheme } from "@/hooks/useTheme";
import type { WordRange } from "@/lib/changed-words";
import { languageOfFile } from "@/lib/file-languages";

// The light theme colors <pre> with backgroundColor, the dark one with the background shorthand:
// dropped, as CodeBlock does, so a theme switch never makes React remove one beside the other.
const darkTheme = {
  ...vscDarkPlus,
  'pre[class*="language-"]': {
    ...vscDarkPlus['pre[class*="language-"]'],
  },
};
delete darkTheme['pre[class*="language-"]'].background;

/** The class that marks a changed word on a diff line of that kind (globals.css). */
export function changedWordClass(type: "added" | "removed"): string {
  return type === "added" ? "diff-word-added" : "diff-word-removed";
}

/** Plain text with its changed words in marking spans; the text itself as it was when none. */
export function markedText(text: string, ranges: readonly WordRange[] | undefined, className: string): ReactNode {
  if (!ranges?.length) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end], index) => {
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<span key={index} className={className}>{text.slice(start, end)}</span>);
    at = end;
  });
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

type SyntaxRenderer = NonNullable<SyntaxHighlighterProps["renderer"]>;
type SyntaxNode = Parameters<SyntaxRenderer>[0]["rows"][number];

/**
 * The highlighter's nodes with each text node split where a mark starts or ends, the marked
 * pieces wrapped in a span inside the token's own: tokens keep their colors, the text stays one
 * run for copying and find, and the mark only adds a background.
 */
function markNodes(nodes: SyntaxNode[], ranges: readonly WordRange[], className: string, cursor: { at: number }): SyntaxNode[] {
  return nodes.flatMap((node): SyntaxNode[] => {
    if (node.type !== "text") {
      return [{ ...node, children: node.children ? markNodes(node.children, ranges, className, cursor) : node.children }];
    }
    const value = String(node.value ?? "");
    const start = cursor.at;
    const end = start + value.length;
    cursor.at = end;
    const pieces: SyntaxNode[] = [];
    let at = start;
    for (const [markStart, markEnd] of ranges) {
      const from = Math.max(markStart, at);
      const to = Math.min(markEnd, end);
      if (from >= to) continue;
      if (from > at) pieces.push({ type: "text", value: value.slice(at - start, from - start) });
      pieces.push({
        type: "element",
        tagName: "span",
        properties: { className: [className] },
        children: [{ type: "text", value: value.slice(from - start, to - start) }],
      });
      at = to;
    }
    if (pieces.length === 0) return [node];
    if (at < end) pieces.push({ type: "text", value: value.slice(at - start) });
    return pieces;
  });
}

function markedRenderer(ranges: readonly WordRange[], className: string): SyntaxRenderer {
  return function MarkedRows({ rows, stylesheet, useInlineStyles }) {
    return markNodes(rows, ranges, className, { at: 0 }).map((node, index) =>
      renderSyntaxNode({ node, stylesheet, useInlineStyles, key: `marked-${index}` }),
    );
  };
}

/**
 * Text in a language's colors, for a box that draws its own background, padding and lines: only the
 * tokens are colored, with no <pre> wrapper, so the inline flow stays intact. The theme's <pre>
 * rules (vs draws a border, both set `white-space: pre` and their own font) would land on the
 * wrapper span: they are reset so the box keeps its line height. The code span's `white-space` is
 * the highlighter's own (`wrapLongLines`), so a wrap toggle reaches it as a prop. Memoized: a
 * render for any other reason reuses the tokens instead of running Prism again.
 */
export const HighlightedText = memo(function HighlightedText({
  text,
  language,
  prismReady,
  isDark,
  wrapLines,
  marks,
  markClassName = "",
}: {
  text: string;
  language: string;
  prismReady: boolean;
  isDark: boolean;
  wrapLines: boolean;
  /** Changed words to mark, in `markClassName`: keep the array stable, or the memo runs Prism again. */
  marks?: readonly WordRange[];
  markClassName?: string;
}) {
  if (!prismReady || language === "text" || !text) {
    return <>{text ? markedText(text, marks, markClassName) : "\u00a0"}</>;
  }
  return (
    <SyntaxHighlighter
      language={language}
      style={isDark ? darkTheme : vs}
      showLineNumbers={false}
      wrapLongLines={wrapLines}
      renderer={marks?.length ? markedRenderer(marks, markClassName) : undefined}
      PreTag="span"
      CodeTag="span"
      customStyle={{
        margin: 0,
        padding: 0,
        border: 0,
        backgroundColor: "transparent",
        display: "inline",
        overflow: "visible",
        fontFamily: "inherit",
        fontSize: "inherit",
        lineHeight: "inherit",
        whiteSpace: "inherit",
        overflowWrap: "inherit",
        wordBreak: "inherit",
      }}
      codeTagProps={{
        style: {
          fontFamily: "var(--font-mono)",
          fontWeight: "var(--font-mono-weight)",
        },
      }}
    >
      {text}
    </SyntaxHighlighter>
  );
});

/**
 * Lines a tool card colors at most, half the Source view's limit: the colors come in one task, and
 * with the CPU slowed 4x, as on a slow phone, 1,000 lines held the page for about 0.4 s.
 */
export const FILE_TEXT_HIGHLIGHT_MAX_LINES = 500;

function hasMoreLinesThan(text: string, max: number): boolean {
  let lines = text.endsWith("\n") ? 0 : 1;
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
    lines += 1;
    if (lines > max) return true;
  }
  return false;
}

/**
 * A file's text in a tool card, in the colors its path asks for, as pi's TUI draws a read and a
 * write. It shows plain first and takes its colors when there is time, like a long code fence;
 * past FILE_TEXT_HIGHLIGHT_MAX_LINES it stays plain.
 */
export function FileText({ text, path }: { text: string; path: string }) {
  const { isDark } = useTheme();
  const language = hasMoreLinesThan(text, FILE_TEXT_HIGHLIGHT_MAX_LINES) ? "text" : languageOfFile(path);
  const ready = useHighlightTurn(language, text.length, language !== "text");
  return (
    // The theme's tab width from the start, so taking the colors moves no text.
    <span style={{ tabSize: 4 }}>
      <HighlightedText text={text} language={language} prismReady={ready} isDark={isDark} wrapLines />
    </span>
  );
}
