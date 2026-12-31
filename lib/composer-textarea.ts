// The composer's textarea: replacing a range as typing would (undoable), pasted
// links as Markdown, growing with its text, and keeping the caret in view.

export function setTextareaRange(textarea: HTMLTextAreaElement, start: number, end: number, text: string): void {
  textarea.setRangeText(text, start, end, "end");
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

// Replace [start, end) with `text` as native edits so the textarea's own
// undo/redo history records them. With a collapsed caret inside the range the
// typed prefix is deleted and the tail forward-deleted, so undo returns to
// what the user had typed.
export function replaceTextareaRange(
  textarea: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
  cursorOffset = text.length,
): void {
  const selectionStart = textarea.selectionStart;
  const selectionEnd = textarea.selectionEnd;
  textarea.focus();

  if (selectionStart === selectionEnd && start <= selectionStart && end >= selectionEnd) {
    const finalLength = textarea.value.length - (end - start) + text.length;
    for (let edits = selectionStart - start; edits > 0 && textarea.selectionStart > start; edits--) {
      if (!document.execCommand("delete")) break;
    }
    if (document.execCommand("insertText", false, text)) {
      for (let edits = end - selectionEnd; edits > 0 && textarea.value.length > finalLength; edits--) {
        if (!document.execCommand("forwardDelete")) break;
      }
    } else {
      // Whatever prefix the deletes left is still in [start, caret); the tail is untouched.
      setTextareaRange(textarea, start, textarea.selectionStart + (end - selectionEnd), text);
    }
  } else {
    textarea.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, text)) setTextareaRange(textarea, start, end, text);
  }

  if (cursorOffset !== text.length) {
    textarea.setSelectionRange(start + cursorOffset, start + cursorOffset);
  }
}

/** A link whose text is its address (`https://example.com`, `me@example.com`): it says all as it is. */
function isPlainAddress(label: string, href: string): boolean {
  if (href === label || href === `mailto:${label}`) return true;
  try {
    return new URL(label).href === new URL(href).href;
  } catch {
    return false;
  }
}

export function replaceLinksWithMarkdown(
  text: string,
  links: Iterable<{ label: string; href: string; occurrence: number }>,
): string | null {
  let result = "";
  let searchFrom = 0;
  let replaced = false;

  for (const { label, href, occurrence } of links) {
    if (!label || !href || isPlainAddress(label, href)) continue;
    let index = 0;
    for (let match = 0; match <= occurrence; match++) {
      index = text.indexOf(label, match ? index + label.length : 0);
      if (index < 0) break;
    }
    if (index < searchFrom) continue;
    const escapedLabel = label.replace(/([\\[\]])/g, "\\$1");
    const escapedHref = href.replace(/([\\()])/g, "\\$1");
    result += `${text.slice(searchFrom, index)}[${escapedLabel}](${escapedHref})`;
    searchFrom = index + label.length;
    replaced = true;
  }

  return replaced ? result + text.slice(searchFrom) : null;
}

/**
 * The composer's height cap, as CSS. pi's TUI editor grows to 30% of the
 * terminal's rows (5 lines at least); the composer grows to 30% of the
 * viewport, never under 200 px. `--app-viewport-height` is the visual
 * viewport's height while a phone keyboard is open, so there the cap stays
 * 200 px. Auto-grow reads the box's resolved `max-height`, so this is the one
 * place the cap is set.
 */
export const COMPOSER_MAX_HEIGHT = "max(200px, calc(var(--app-viewport-height, 100dvh) * 0.3))";

const COMPOSER_MIN_CAP = 200;

function composerHeightCap(ta: HTMLTextAreaElement): number {
  const view = ta.ownerDocument?.defaultView;
  const cap = view ? Number.parseFloat(view.getComputedStyle(ta).maxHeight) : Number.NaN;
  return Number.isFinite(cap) ? cap : COMPOSER_MIN_CAP;
}

/**
 * The composer's auto-grow step: fit the text to its cap (COMPOSER_MAX_HEIGHT),
 * then let a scrollbar appear only when the text is still taller than the box.
 *
 * The height comes from the value, not from scrollHeight: a wrapped
 * placeholder counts toward scrollHeight too, so an empty box would grow to
 * its own hint's lines. Only typed text scrolls, so a placeholder that
 * overflows the box stays cut off instead of showing a scrollbar. A suggested
 * next message (`data-suggestion`) is read before it is taken, so the box does
 * fit that one.
 *
 * The "auto" step clamps scrollTop to 0, so the scroll the browser gave the
 * caret is captured first and restored last; a caret at the end follows the
 * end of the text instead.
 */
export function autoGrowTextarea(ta: HTMLTextAreaElement): void {
  // The "auto" step fits the whole text, which clamps scrollTop to 0; keep the
  // scroll the browser gave the caret (typing at the end had already scrolled
  // it into view), or the capped height hides the caret again.
  const scrollTop = ta.scrollTop;
  ta.style.height = "auto";
  ta.style.height = `${ta.value || ta.dataset?.suggestion ? Math.min(ta.scrollHeight, composerHeightCap(ta)) : ta.clientHeight}px`;
  ta.style.overflowY = ta.value && ta.scrollHeight > ta.clientHeight ? "auto" : "hidden";
  ta.scrollTop = scrollTop;
  // A re-wrap with no keystroke (the run's buttons narrowing the composer, a
  // font change) brings no browser caret scroll, so the old offset can leave an
  // end caret below the fold.
  if (ta.value) scrollTextareaCaretIntoView(ta);
}

/**
 * A programmatic value change (history restore, draft restore, follow-up
 * prepend, pasted markdown) moves the caret without a native edit, so nothing
 * scrolls it into view. A textarea cannot report its caret's pixel position,
 * so only the common case is handled: a caret at the very end scrolls an
 * overflowing box to its bottom.
 */
export function scrollTextareaCaretIntoView(ta: HTMLTextAreaElement): void {
  if (ta.selectionEnd === ta.value.length) ta.scrollTop = ta.scrollHeight;
}
