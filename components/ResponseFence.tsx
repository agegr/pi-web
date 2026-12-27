import { createContext, useContext } from "react";
import type { Element } from "hast";
import { parseFenceBlock } from "@/lib/markdown-blocks";
import { CodeBlock } from "./MermaidBlock";
import { ResponseWidget } from "./ResponseWidget";

interface ReplyChunk {
  source: string;
  offset: number;
  replyBlockKey: string | null;
  openings: number[];
}

// Count candidate lines, including quoted examples in longer fences, before
// rendering. The Markdown parser still decides which ones really are fences.
export function responseOpenings(markdown: string): number[] {
  const offsets: number[] = [];
  if (!/pi-ui/i.test(markdown)) return offsets;
  for (const match of markdown.matchAll(/^(?:`{3,}|~{3,})[ \t]*pi-ui[ \t]*\r?\n/gim)) {
    offsets.push(match.index);
    if (offsets.length === 4) break;
  }
  return offsets;
}

export const ReplySource = createContext<ReplyChunk | null>(null);

/** ReactMarkdown also emits code for unclosed fences and raw <code> tags.
 * Check the actual source span, including the marker, on both render paths. */
export function ResponseFence({ node, code, streaming, closed }: {
  node?: Element; code: string; streaming?: boolean; closed?: boolean;
}) {
  const chunk = useContext(ReplySource);
  const fallback = <CodeBlock code={code} lang="pi-ui" isStreaming={streaming} />;
  if (!chunk) return fallback;
  const start = chunk.offset + (node?.position?.start.offset ?? 0);
  if (!chunk.openings.includes(start)) return fallback;
  const end = node?.position?.end.offset ?? chunk.source.length;
  // The standalone streaming path has already parsed this fence.
  if (node) {
    if (node.position?.start.column !== 1) return fallback;
    const source = chunk.source.slice(node.position.start.offset, end);
    closed = parseFenceBlock(source.replace(/\r\n?/g, "\n"))?.closed;
  }
  // At the live edge even a matching marker could still grow a suffix.
  if (streaming && (!closed || (end === chunk.source.length && !chunk.source.endsWith("\n")))) {
    return <div className="response-pending" aria-busy="true">pi-ui …</div>;
  }
  if (!closed) return fallback;
  const id = chunk.replyBlockKey === null ? null : JSON.stringify([chunk.replyBlockKey, start]);
  return <ResponseWidget code={code} id={id} fallback={fallback} />;
}
