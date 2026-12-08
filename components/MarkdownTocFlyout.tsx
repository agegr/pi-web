"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import { filterMarkdownTocHeadings, type MarkdownTocItem } from "@/lib/markdown-toc";

interface MarkdownTocFlyoutProps {
  headings: readonly MarkdownTocItem[];
  activeIndex: number | null;
  toggleButtonRef?: RefObject<HTMLButtonElement | null>;
  onSelect: (item: MarkdownTocItem) => void;
  onClose: (reason: "escape" | "outside") => void;
}

export function MarkdownTocFlyout({
  headings,
  activeIndex,
  toggleButtonRef,
  onSelect,
  onClose,
}: MarkdownTocFlyoutProps) {
  const { t } = useI18n();
  const [filterQuery, setFilterQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const flyoutRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef(new Map<number, HTMLButtonElement>());
  const filterQueryRef = useRef(filterQuery);
  filterQueryRef.current = filterQuery;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const filtered = useMemo(
    () => filterMarkdownTocHeadings(headings, filterQuery),
    [headings, filterQuery],
  );

  // Auto-focus the filter box on desktop, and bring the active section into view.
  useEffect(() => {
    const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
    if (!coarse) {
      inputRef.current?.focus({ preventScroll: true });
    }
    if (activeIndex !== null) {
      itemRefs.current.get(activeIndex)?.scrollIntoView({ block: "nearest" });
    }
    // Only on initial open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Capture-phase Escape so closing the fly-out never aborts a running agent.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      if (filterQueryRef.current) {
        setFilterQuery("");
        setHighlightedIndex(null);
        inputRef.current?.focus({ preventScroll: true });
        return;
      }
      onCloseRef.current("escape");
    };

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, []);

  // Close on clicks outside the fly-out (leaving clicks on the toggle button to toggle).
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (flyoutRef.current?.contains(target)) return;
      if (toggleButtonRef?.current?.contains(target)) return;
      onCloseRef.current("outside");
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [toggleButtonRef]);

  const scrollHighlightedIntoView = (filteredPos: number) => {
    const item = filtered[filteredPos];
    if (!item) return;
    itemRefs.current.get(item.index)?.scrollIntoView({ block: "nearest" });
  };

  const handleFilterChange = (nextQuery: string) => {
    setFilterQuery(nextQuery);
    if (nextQuery.trim()) {
      const nextFiltered = filterMarkdownTocHeadings(headings, nextQuery);
      setHighlightedIndex(nextFiltered.length > 0 ? 0 : null);
    } else {
      setHighlightedIndex(null);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      if (filtered.length === 0) return;
      event.preventDefault();
      const next = highlightedIndex === null ? 0 : (highlightedIndex + 1) % filtered.length;
      setHighlightedIndex(next);
      scrollHighlightedIntoView(next);
    } else if (event.key === "ArrowUp") {
      if (filtered.length === 0) return;
      event.preventDefault();
      const next = highlightedIndex === null
        ? filtered.length - 1
        : (highlightedIndex - 1 + filtered.length) % filtered.length;
      setHighlightedIndex(next);
      scrollHighlightedIntoView(next);
    } else if (event.key === "Enter" && event.target === inputRef.current) {
      if (filtered.length === 0) return;
      event.preventDefault();
      const target = filtered[highlightedIndex ?? 0];
      if (target) onSelect(target);
    }
  };

  return (
    <div
      ref={flyoutRef}
      role="dialog"
      aria-label={t("files.toc")}
      className="file-viewer-toc-flyout"
      onKeyDown={handleKeyDown}
    >
      <div className="file-viewer-toc-filter">
        <input
          ref={inputRef}
          type="text"
          value={filterQuery}
          onChange={(event) => handleFilterChange(event.target.value)}
          placeholder={t("files.tocFilterPlaceholder")}
          aria-label={t("files.tocFilterPlaceholder")}
          autoComplete="off"
          spellCheck={false}
          className="file-viewer-toc-filter-input"
        />
      </div>

      <div className="file-viewer-toc-list" role="list">
        {filtered.length === 0 ? (
          <div className="file-viewer-toc-empty" role="status">
            {t("files.tocNoMatches")}
          </div>
        ) : (
          filtered.map((item, pos) => {
            const isActive = activeIndex === item.index;
            const isHighlighted = highlightedIndex === pos;
            const className = [
              "file-viewer-toc-item",
              item.indent === 0 ? "is-top" : "",
              isActive ? "is-active" : "",
              isHighlighted ? "is-highlighted" : "",
            ].filter(Boolean).join(" ");

            return (
              <button
                key={`${item.index}-${item.anchor}`}
                ref={(el) => {
                  if (el) itemRefs.current.set(item.index, el);
                  else itemRefs.current.delete(item.index);
                }}
                type="button"
                role="listitem"
                data-toc-level={item.level}
                data-toc-active={isActive ? "true" : undefined}
                aria-current={isActive ? "location" : undefined}
                title={item.text}
                className={className}
                style={{ "--toc-indent": item.indent } as CSSProperties}
                onClick={() => onSelect(item)}
              >
                <span className="file-viewer-toc-item-label">{item.text}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
