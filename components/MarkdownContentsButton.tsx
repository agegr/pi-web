"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import { SidebarMenu, type SidebarMenuAnchor, type SidebarMenuItem } from "./SidebarMenu";

/** Headings a document needs for the button: with fewer, the list says nothing scrolling does not. */
const MIN_HEADINGS = 3;
const HEADING_SELECTOR = "[data-heading-anchor]";

export interface MarkdownHeading {
  anchor: string;
  label: string;
  /** 0 for the document's topmost heading level. */
  level: number;
}

/**
 * The rendered headings, in document order. They are read from the page, not
 * parsed from the source again, so HTML headings count and `#` lines in code
 * do not. One with no text (a logo) has nothing to list.
 */
export function readMarkdownHeadings(root: ParentNode): MarkdownHeading[] {
  const headings = Array.from(root.querySelectorAll<HTMLElement>(HEADING_SELECTOR)).map((element) => {
    const copy = element.cloneNode(true) as HTMLElement;
    // KaTeX writes a formula twice; this copy is for screen readers.
    copy.querySelectorAll(".katex-mathml").forEach((math) => math.remove());
    return {
      anchor: element.dataset.headingAnchor ?? "",
      label: (copy.textContent ?? "").replace(/\s+/g, " ").trim(),
      level: Number(element.tagName.slice(1)),
    };
  }).filter((heading) => heading.label);
  const top = Math.min(...headings.map((heading) => heading.level));
  return headings.map((heading) => ({ ...heading, level: heading.level - top }));
}

function scrollToHeading(root: ParentNode | null, anchor: string) {
  // Looked up again: a file that changed on disk may have rendered anew under the open list.
  const heading = root?.querySelector<HTMLElement>(`[data-heading-anchor="${CSS.escape(anchor)}"]`);
  // A heading folded into a closed <details> has no place to scroll to.
  for (let fold = heading?.closest<HTMLDetailsElement>("details:not([open])"); fold; fold = fold.parentElement?.closest("details:not([open])")) {
    fold.open = true;
  }
  heading?.scrollIntoView({ block: "start" });
}

interface Props {
  /** The rendered document. */
  rootRef: RefObject<HTMLElement | null>;
  /** What the document is rendered from: its headings are counted again when either changes. */
  source: string;
  plugins: unknown;
}

/** The Markdown preview's table of contents: a menu of its headings (a bottom sheet on a phone). */
export function MarkdownContentsButton({ rootRef, source, plugins }: Props) {
  const { t } = useI18n();
  const mobile = useIsMobile();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [available, setAvailable] = useState(false);
  const [menu, setMenu] = useState<{ anchor: SidebarMenuAnchor; items: SidebarMenuItem[] } | null>(null);

  useEffect(() => {
    setAvailable(rootRef.current !== null && readMarkdownHeadings(rootRef.current).length >= MIN_HEADINGS);
  }, [rootRef, source, plugins]);

  const open = () => {
    const root = rootRef.current;
    const button = buttonRef.current;
    if (!root || !button) return;
    const { left, top, right, bottom } = button.getBoundingClientRect();
    setMenu({
      anchor: { kind: "rect", rect: { left, top, right, bottom }, align: "end" },
      items: readMarkdownHeadings(root).map(({ anchor, label, level }) => ({
        type: "item",
        id: anchor,
        label,
        title: label,
        level,
        onSelect: () => scrollToHeading(rootRef.current, anchor),
      })),
    });
  };

  if (!available) return null;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={open}
        title={t("files.contents")}
        aria-label={t("files.contents")}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        className="file-viewer-icon-button"
        style={menu ? { background: "var(--bg-selected)", color: "var(--text)" } : undefined}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 6h11" />
          <path d="M9 12h11" />
          <path d="M9 18h11" />
          <path d="M4 6h.01" />
          <path d="M4 12h.01" />
          <path d="M4 18h.01" />
        </svg>
      </button>
      <SidebarMenu
        open={menu !== null}
        anchor={menu?.anchor ?? null}
        sheet={mobile}
        ariaLabel={t("files.contents")}
        title={t("files.contents")}
        items={menu?.items}
        cancelLabel={t("sidebar.cancel")}
        onClose={() => setMenu(null)}
        returnFocusTo={buttonRef.current}
        width={280}
      />
    </>
  );
}
