"use client";

import { useLayoutEffect, useRef } from "react";
import { useStreamingSelector, selectStreamingMessage } from "@/hooks/useStreamingSelector";
import { stripAnsi } from "@/lib/ansi";
import { streamingPreview } from "@/lib/process-details";
import type { StreamingStore } from "@/lib/streaming-message";

interface Props {
  store: StreamingStore;
  /** The running turn's newest committed thought, shown when the streaming answer has none yet. */
  committedThought?: string;
}

/**
 * The newest thought of a going run under its folded line, as Pi Roam's run line
 * shows it: the streaming thought while there is one, else the newest committed
 * one. Once the streaming answer has words the preview goes away (the answer
 * streams below). Only this component re-renders per streamed chunk.
 */
export function RunThoughtPreview({ store, committedThought }: Props) {
  const streaming = useStreamingSelector(store, selectStreamingMessage);
  const preview = streamingPreview(streaming);
  const thought = preview.hasText ? undefined : preview.thought ?? committedThought;
  const shown = thought === undefined ? undefined : stripAnsi(thought);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  // Like Pi Roam's run detail: the room keeps five lines and follows the newest text as it arrives.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller !== null) scroller.scrollTop = scroller.scrollHeight;
  }, [shown]);
  if (shown === undefined) return null;
  return (
    <div data-run-thought="" aria-live="off" style={{ position: "relative", fontSize: 13, margin: "-6px 0 14px" }}>
      <div
        ref={scrollerRef}
        className="run-thought-scroll"
        dir="auto"
        style={{
          maxHeight: "7.25em",
          overflowY: "auto",
          overflowWrap: "anywhere",
          whiteSpace: "pre-wrap",
          color: "var(--text-muted)",
          lineHeight: 1.45,
        }}
      >
        {shown}
      </div>
    </div>
  );
}
