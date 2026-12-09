/**
 * Press-and-hold Paste in the terminal on a touch screen (iOS).
 *
 * iOS opens its edit menu (Paste) only for a press on text that can be selected or on a
 * text box that can be edited. xterm's output is `user-select: none`, and its hidden text
 * box sits one cell wide at the cursor, `opacity: 0` (WebKit suppresses its edit menu for a
 * transparent text box) and `user-select: none` inherited from `.xterm`. On a desktop xterm
 * moves that text box under the mouse on `contextmenu`, which iOS never fires for a touch.
 *
 * So on a touch screen this moves the text box under the finger as the touch starts, held
 * there with `!important` CSS (xterm puts it back at the cursor with inline styles on every
 * cursor move), and the CSS in `app/globals.css` (`.xterm.touch-paste`) makes it editable
 * and invisible without `opacity: 0`. The touch keeps the target it started on, so a drag
 * still scrolls; only the press-and-hold and the tap's mouse events find the text box.
 * The text box goes back to the cursor once something is typed or pasted, or it loses focus.
 *
 * xtermjs/xterm.js issue 3727 and pull request 5961 (open) fix this inside xterm.
 */

export const TOUCH_PASTE_CLASS = "touch-paste";
export const TOUCH_PASTE_HELD_CLASS = "touch-paste-held";
/** The text box's size under the finger: Apple's smallest touch target. */
export const TOUCH_PASTE_TARGET_PX = 44;

export function touchPastePosition(
  touch: { clientX: number; clientY: number },
  screen: { left: number; top: number },
): { x: number; y: number } {
  const half = TOUCH_PASTE_TARGET_PX / 2;
  return { x: Math.round(touch.clientX - screen.left - half), y: Math.round(touch.clientY - screen.top - half) };
}

export function attachTouchPaste(root: HTMLElement, screen: HTMLElement, textarea: HTMLTextAreaElement): () => void {
  root.classList.add(TOUCH_PASTE_CLASS);
  const release = () => root.classList.remove(TOUCH_PASTE_HELD_CLASS);
  const onTouchStart = (event: TouchEvent) => {
    if (event.touches.length !== 1) {
      release();
      return;
    }
    const { x, y } = touchPastePosition(event.touches[0], screen.getBoundingClientRect());
    root.style.setProperty("--touch-paste-x", `${x}px`);
    root.style.setProperty("--touch-paste-y", `${y}px`);
    root.classList.add(TOUCH_PASTE_HELD_CLASS);
  };
  // After the paste event, so the menu's own paste still finds the text box.
  const onPaste = () => setTimeout(release, 0);
  root.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  textarea.addEventListener("keydown", release);
  textarea.addEventListener("compositionstart", release);
  textarea.addEventListener("input", release);
  textarea.addEventListener("blur", release);
  textarea.addEventListener("paste", onPaste);
  return () => {
    root.removeEventListener("touchstart", onTouchStart, { capture: true });
    textarea.removeEventListener("keydown", release);
    textarea.removeEventListener("compositionstart", release);
    textarea.removeEventListener("input", release);
    textarea.removeEventListener("blur", release);
    textarea.removeEventListener("paste", onPaste);
    release();
    root.classList.remove(TOUCH_PASTE_CLASS);
  };
}

/**
 * xterm sends a paste's text to the shell from the `paste` event but leaves the browser to
 * insert it into the hidden text box as well, where it stays (a password included) until
 * the next key. Cancelling the insertion once xterm has the text keeps the box empty.
 */
export function keepPasteOutOfTextarea(textarea: HTMLTextAreaElement): () => void {
  const onPaste = (event: ClipboardEvent) => {
    if (event.clipboardData?.types.includes("text/plain")) event.preventDefault();
  };
  textarea.addEventListener("paste", onPaste);
  return () => textarea.removeEventListener("paste", onPaste);
}

/** Reading the clipboard from a button needs a secure page (https or localhost). */
export function canReadClipboard(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && typeof navigator.clipboard?.readText === "function";
}
