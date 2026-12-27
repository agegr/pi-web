import { useRef, type PointerEvent, type TouchEvent } from "react";

function canSwipe() {
  return window.matchMedia("(orientation: portrait)").matches
    && !document.documentElement.matches("[data-keyboard-open], [data-zoomed]")
    && (window.visualViewport?.scale ?? 1) <= 1.01
    && document.getSelection()?.isCollapsed !== false
    && !document.querySelector('dialog[open], [aria-modal="true"], .chat-input-controls [aria-expanded="true"], .chat-input-controls .motion-open-up');
}

function inTranscript(target: EventTarget, root: HTMLElement) {
  if (!(target instanceof Element) || !root.contains(target)) return false;
  const scroll = target.closest("[data-chat-scroll]");
  if (!scroll || target.closest('pre, table, .markdown-code-block, button, a, input, textarea, select, summary, [contenteditable], [role="button"], [role="slider"], img, video, audio, canvas, iframe')) return false;
  for (let node: Element | null = target; node && node !== scroll; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return false;
  }
  return true;
}

/** Observe a single right swipe without taking scrolling or zoom away from the browser. */
export function useSessionSwipe(enabled: boolean, openSessions: () => void) {
  const swipe = useRef<{ x: number; y: number; start: number; peak: number } | null>(null);
  const cancel = () => { swipe.current = null; };

  // Start on pointerdown: this same press can dismiss a menu before touchstart.
  // Follow touch events from there: scrolling can cancel the pointer stream.
  function start(event: PointerEvent<HTMLElement>) {
    cancel();
    if (!enabled || event.pointerType !== "touch" || !event.isPrimary) return;
    const { clientX: x, clientY: y } = event;
    if (x < 32 || x > window.innerWidth - 32 || !inTranscript(event.target, event.currentTarget) || !canSwipe()) return;
    swipe.current = { x, y, start: event.timeStamp, peak: 0 };
  }

  function track(event: TouchEvent) {
    const s = swipe.current;
    if (!s) return;
    const end = event.type === "touchend";
    const touch = end ? event.changedTouches[0] : event.touches[0];
    if (!enabled || !touch || event.touches.length !== (end ? 0 : 1) || event.timeStamp - s.start > 700) return cancel();
    const dx = touch.clientX - s.x;
    const dy = Math.abs(touch.clientY - s.y);
    // Reject a scroll or a change of direction even if it later turns right.
    if (dx < s.peak - 14 || dy > Math.max(12, dx * 0.55)) return cancel();
    s.peak = Math.max(s.peak, dx);
    if (!end) return;
    cancel();
    if (dx >= Math.min(80, Math.max(54, window.innerWidth * 0.16)) && dy <= dx * 0.45 && canSwipe()) openSessions();
  }

  return {
    onPointerDownCapture: start,
    onTouchStartCapture: track,
    onTouchMoveCapture: track,
    onTouchEndCapture: track,
    onTouchCancelCapture: cancel,
  };
}
