"use client";

import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { setFileDraftText, type FileDraft } from "@/lib/file-drafts";
import { detectIndentUnit, indentEdit, plainTextHtml, type TextareaEdit } from "@/lib/text-editor";

interface Props {
  filePath: string;
  draft: FileDraft;
  label: string;
  wrapLines: boolean;
  /** Focus the textarea once mounted: true when the user just chose Edit. */
  focusOnMount: boolean;
  onSave: () => void;
}

/**
 * Puts one replacement in through the browser's editing command, so the
 * textarea's own undo takes it back, and falls back to `setRangeText` where
 * the command is refused. Several lines go in as escaped HTML, which a textarea
 * takes as plain text: Chrome's `insertText` types them one by one, 19 s for
 * the 2,250 lines of a large source file. Safari drops a line break that ends
 * the HTML and still reports success: empty lines at the end stay out of the
 * edit, and text that ends in one all the same is typed.
 */
export function applyTextareaEdit(textarea: HTMLTextAreaElement, filePath: string, edit: TextareaEdit): void {
  const { start } = edit;
  const { value } = textarea;
  let { end, text } = edit;
  while (text.endsWith("\n") && end > start && value[end - 1] === "\n") {
    text = text.slice(0, -1);
    end -= 1;
  }
  textarea.setSelectionRange(start, end);
  const inserted = text === ""
    ? document.execCommand("delete")
    : (text.includes("\n") && !text.endsWith("\n") && document.execCommand("insertHTML", false, plainTextHtml(text)))
      || document.execCommand("insertText", false, text);
  if (!inserted) {
    textarea.setRangeText(text, start, end, "end");
    setFileDraftText(filePath, textarea.value);
  }
  textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
}

/**
 * The file viewer's editor (ADR 0009): a plain textarea over the draft. It is
 * uncontrolled, so typing re-renders nothing; the draft's `revision` keys it
 * when the draft is replaced. Tab indents by the file's own unit until Esc
 * lets go of it, so keyboard users can still move on.
 */
export function FileTextEditor({ filePath, draft, label, wrapLines, focusOnMount, onSave }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const tabReleasedRef = useRef(false);
  const indentUnit = useMemo(() => detectIndentUnit(draft.original), [draft.original]);

  useEffect(() => {
    if (!focusOnMount) return;
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(0, 0);
  }, [focusOnMount]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const textarea = event.currentTarget;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave();
      return;
    }
    if (event.key === "Escape") {
      // Never discards the draft; inside a textarea it never stops the agent either.
      tabReleasedRef.current = true;
      event.preventDefault();
      return;
    }
    if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey || tabReleasedRef.current) return;
    event.preventDefault();
    const edit = indentEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, indentUnit, event.shiftKey);
    if (edit) applyTextareaEdit(textarea, filePath, edit);
  };

  return (
    <textarea
      key={draft.revision}
      ref={textareaRef}
      className={wrapLines ? "file-text-editor is-wrapped" : "file-text-editor"}
      aria-label={label}
      defaultValue={draft.text}
      wrap={wrapLines ? "soft" : "off"}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      autoComplete="off"
      onFocus={() => { tabReleasedRef.current = false; }}
      onInput={(event) => setFileDraftText(filePath, event.currentTarget.value)}
      onKeyDown={handleKeyDown}
    />
  );
}
