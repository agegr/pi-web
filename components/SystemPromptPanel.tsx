"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { displayPathWithin } from "@/lib/display-path";
import type { Translate } from "@/lib/i18n/types";
import { splitSystemPrompt } from "@/lib/system-prompt-parts";
import { SidePanelIcon } from "./SidebarIcons";

interface Props {
  /** The session's folder: its own context files are listed relative to it. */
  cwd: string | null;
  loading: boolean;
  /** Opens a context file in the file viewer, where it can be edited. */
  onOpenFile: (filePath: string) => void;
  prompt: string | null;
  translate: Translate;
}

// pi escapes the <available_skills> block as XML, so every quote in a skill
// description reaches us as &quot;. This panel is for reading the prompt, so
// unfold those entities back. One pass, left to right: "&amp;quot;" came from a
// literal "&quot;" in the source and must not unfold a second time.
const promptEntities = /&(?:amp|lt|gt|quot|#39|apos);/g;
const promptEntityText: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
};

export function decodePromptEntities(text: string): string {
  return text.replace(promptEntities, (entity) => promptEntityText[entity] ?? entity);
}

/** How far the text is scrolled when the part at `index` is at the top. */
function partOffset(text: Element, index: number): number {
  return text.children[index].getBoundingClientRect().top - text.children[0].getBoundingClientRect().top;
}

/** The whole prompt as the model gets it, with a list of pi's sections that jumps to each. */
export function SystemPromptPanel({ cwd, loading, onOpenFile, prompt, translate }: Props) {
  const parts = useMemo(
    () => splitSystemPrompt(prompt ?? "").map((part) => ({ ...part, text: decodePromptEntities(part.text) })),
    [prompt],
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(0);
  // Where a pick left the text. The last parts are too short to reach the top, so the pick stays
  // marked until the text is scrolled from there.
  const pickedTopRef = useRef<number | null>(null);

  const markPartAtTop = useCallback(() => {
    const scroller = scrollRef.current;
    const text = textRef.current;
    if (!scroller || !text || scroller.scrollTop === pickedTopRef.current) return;
    pickedTopRef.current = null;
    let top = 0;
    while (top + 1 < text.children.length && partOffset(text, top + 1) <= scroller.scrollTop + 1) top += 1;
    setCurrent(top);
  }, []);

  useLayoutEffect(() => {
    pickedTopRef.current = null;
    markPartAtTop();
  }, [parts, markPartAtTop]);

  useLayoutEffect(() => {
    listRef.current?.children[current]?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const jumpTo = (index: number) => {
    const scroller = scrollRef.current;
    const text = textRef.current;
    if (!scroller || !text) return;
    scroller.scrollTop = partOffset(text, index);
    pickedTopRef.current = scroller.scrollTop;
    setCurrent(index);
  };

  return (
    <div className={`system-info-panel${parts.length > 1 ? "" : " unlisted"}`}>
      {parts.length > 1 && (
        <nav className="system-info-nav" aria-label={translate("system.prompt")}>
          <div ref={listRef} className="system-info-list">
            {parts.map((part, index) => {
              const name = part.file ? displayPathWithin(part.name, cwd ?? "") : part.name;
              const item = (
                <button
                  key={index}
                  type="button"
                  className={`system-info-item${part.file ? " nested" : ""}${index === current ? " selected" : ""}`}
                  aria-current={index === current ? "true" : undefined}
                  title={part.file ? part.name : undefined}
                  onClick={() => jumpTo(index)}
                >
                  <code>{name}</code>
                </button>
              );
              if (!part.file) return item;
              const openLabel = translate("chat.openWrittenFile", { name });
              return (
                <div key={index} className="system-info-file">
                  {item}
                  <button
                    type="button"
                    className="open-file-key"
                    aria-label={openLabel}
                    title={openLabel}
                    onClick={() => onOpenFile(part.name)}
                  >
                    <SidePanelIcon size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        </nav>
      )}

      <section className="system-info-detail" aria-label={translate("system.prompt")}>
        <div ref={scrollRef} className="system-prompt-scroll" onScroll={markPartAtTop}>
          {prompt ? (
            <div ref={textRef} className="system-prompt-text">
              {parts.map((part, index) => (
                <span key={index}>
                  {part.tag && <span className="system-prompt-tag">{part.tag}</span>}
                  {part.text}
                </span>
              ))}
            </div>
          ) : (
            <div className="system-prompt-empty">
              {prompt === ""
                ? translate("system.empty")
                : loading
                  ? translate("system.loading")
                  : translate("system.load")}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
