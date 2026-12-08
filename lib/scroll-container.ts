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
  let containerStyle: CSSStyleDeclaration | null = null;
  while (container && container !== document.body && container !== document.documentElement) {
    const style = getComputedStyle(container);
    const scrollsVertically = /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrollsVertically && container.scrollHeight > container.clientHeight) {
      containerStyle = style;
      break;
    }
    container = container.parentElement;
  }
  if (!container || container === document.body || container === document.documentElement) return false;

  const elementRect = element.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  // The scrollport is the padding box; a border sits outside it.
  const borderTop = parseFloat(containerStyle?.borderTopWidth ?? "") || 0;
  const borderBottom = parseFloat(containerStyle?.borderBottomWidth ?? "") || 0;
  const containerTop = containerRect.top + borderTop;
  const containerBottom = containerRect.bottom - borderBottom;
  // A scroll offset lands on a device pixel, so an element placed exactly on
  // the scrollport's edge can end a fraction of a pixel outside it. Round away
  // from the edge: the element ends inside, never clipped by a fraction.
  if (block === "nearest") {
    if (elementRect.top >= containerTop && elementRect.bottom <= containerBottom) return false;
    container.scrollTop = elementRect.top < containerTop
      ? Math.floor(elementRect.top - containerTop + container.scrollTop)
      : Math.ceil(elementRect.bottom - containerBottom + container.scrollTop);
    return true;
  }

  container.scrollTop = Math.max(0, Math.floor(elementRect.top - containerTop + container.scrollTop));
  return true;
}
