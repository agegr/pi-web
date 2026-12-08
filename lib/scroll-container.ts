/**
 * Scroll an element inside its nearest vertical scroll container.
 *
 * `scrollIntoView()` also scrolls every ancestor, including the document. The
 * app is a fixed 100dvh shell whose panes own their scrolling, so a heading
 * jump or a "back to section" link must move the pane and never the document:
 * the document may be panned while a page is pinch-zoomed, and moving it would
 * take the composer and the top bar with it.
 *
 * The document is deliberately excluded; without a pane to scroll this returns
 * false and leaves the page where it is.
 */
export function scrollIntoNearestContainer(
  element: HTMLElement,
  block: "start" | "nearest" = "start",
): boolean {
  let container = element.parentElement;
  while (container && container !== document.body && container !== document.documentElement) {
    const style = getComputedStyle(container);
    const scrollsVertically = /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrollsVertically && container.scrollHeight > container.clientHeight) break;
    container = container.parentElement;
  }
  if (!container || container === document.body || container === document.documentElement) return false;

  const elementRect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  if (block === "nearest") {
    if (elementRect.top >= containerRect.top && elementRect.bottom <= containerRect.bottom) return false;
    container.scrollTop = elementRect.top < containerRect.top
      ? elementRect.top - containerRect.top + container.scrollTop
      : elementRect.bottom - containerRect.top + container.scrollTop - container.clientHeight;
    return true;
  }

  container.scrollTop = Math.max(0, elementRect.top - containerRect.top + container.scrollTop);
  return true;
}
