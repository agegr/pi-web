import type { ClipboardEvent } from "react";
import { replaceLinksWithMarkdown, replaceTextareaRange, scrollTextareaCaretIntoView } from "./composer-textarea";

// A paste into the composer: images attach, other files take the chat's attach path (upload to
// the working directory), links in copied HTML become Markdown links, and plain text stays the
// browser's own insertion unless the browser drops it (#1513).

export interface ComposerPasteTarget {
  /** The quote composer attaches no images. */
  compact: boolean;
  processImageFiles: (files: File[]) => void;
  /** The chat's attach handler: non-image files upload into the working directory and get mentioned (attach button / drop path). */
  onAttachFiles?: (files: File[]) => void;
  /** The text paste no input event has followed yet; the composer's handleInput clears it. */
  pendingPasteRef: { current: object | null };
  valueRef: { current: string };
  setValue: (value: string) => void;
  setHistoryMenuOpen: (open: boolean) => void;
  updateAtQuery: (text: string, cursor: number | null) => void;
  updateHashQuery: (text: string, cursor: number | null) => void;
}

export function pasteIntoComposer(e: ClipboardEvent<HTMLTextAreaElement>, target: ComposerPasteTarget): void {
  const {
    compact, processImageFiles, onAttachFiles, pendingPasteRef, valueRef, setValue, setHistoryMenuOpen, updateAtQuery, updateHashQuery,
  } = target;
  const items = Array.from(e.clipboardData?.items ?? []);
  // Clipboard files can be images (prompt attachments) or other files (uploaded into cwd through
  // the chat's attach handler, like the attach button and drops). Text stays the browser's own
  // insertion unless the clipboard carries files.
  const files = items
    .filter((item) => item.kind === "file" || item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null && file !== undefined);
  const imageFiles = files.filter((file) => file.type.startsWith("image/"));
  const otherFiles = files.filter((file) => !file.type.startsWith("image/"));
  if (!compact && (imageFiles.length > 0 || (otherFiles.length > 0 && onAttachFiles))) {
    e.preventDefault();
    if (imageFiles.length > 0) processImageFiles(imageFiles);
    if (otherFiles.length > 0) onAttachFiles?.(otherFiles);
    return;
  }

  const html = e.clipboardData.getData("text/html");
  const text = e.clipboardData.getData("text/plain");
  if (text) {
    // A dictation tool that pastes and then restores the clipboard can write
    // it during this event; Chrome then drops its own insertion (#1513). When
    // no input followed the paste, insert the text the event delivered.
    const ta = e.currentTarget;
    const native = e.nativeEvent;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const paste = {};
    pendingPasteRef.current = paste;
    setTimeout(() => {
      if (pendingPasteRef.current !== paste) return;
      pendingPasteRef.current = null;
      if (!native.defaultPrevented && ta.isConnected) replaceTextareaRange(ta, start, end, text);
    }, 0);
  }
  if (!html || !text) return;
  const document = new DOMParser().parseFromString(html, "text/html");
  const links = Array.from(document.querySelectorAll("a[href]"), (link) => {
    const label = link.textContent ?? "";
    const range = document.createRange();
    range.setStart(document.body, 0);
    range.setEndBefore(link);
    return {
      label,
      href: link.getAttribute("href")?.trim() ?? "",
      occurrence: label ? range.toString().split(label).length - 1 : 0,
    };
  });
  const markdown = replaceLinksWithMarkdown(text, links);
  if (markdown === null) return;

  const ta = e.currentTarget;
  const start = ta.selectionStart;
  const nextValue = ta.value.slice(0, start) + markdown + ta.value.slice(ta.selectionEnd);
  e.preventDefault();
  valueRef.current = nextValue;
  setValue(nextValue);
  setHistoryMenuOpen(false);
  updateAtQuery(nextValue, start + markdown.length);
  updateHashQuery(nextValue, start + markdown.length);
  requestAnimationFrame(() => {
    ta.focus();
    ta.setSelectionRange(start + markdown.length, start + markdown.length);
    scrollTextareaCaretIntoView(ta);
  });
}
