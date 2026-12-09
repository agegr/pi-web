type ScrollBlock = "start" | "nearest";

interface ScrollPane {
  element: HTMLElement;
  style: CSSStyleDeclaration;
}

/**
 * The in-app scroll containers around an element, nearest first. The document
 * is deliberately excluded: without a pane, navigation leaves the page where
 * it is.
 */
function scrollPanesAround(element: HTMLElement, nearestOnly = false): ScrollPane[] {
  const panes: ScrollPane[] = [];
  let container = element.parentElement;
  while (container && container !== document.body && container !== document.documentElement) {
    const style = getComputedStyle(container);
    const scrollsVertically = /(auto|scroll|overlay)/.test(style.overflowY);
    if (scrollsVertically && container.scrollHeight > container.clientHeight) {
      panes.push({ element: container, style });
      if (nearestOnly) break;
    }
    container = container.parentElement;
  }
  return panes;
}

function scrollPaneToElement(
  container: HTMLElement,
  containerStyle: CSSStyleDeclaration,
  element: HTMLElement,
  block: ScrollBlock,
): boolean {
  const elementRect = element.getBoundingClientRect();
  const elementStyle = getComputedStyle(element);
  const containerRect = container.getBoundingClientRect();
  // The scrollport is the padding box; a border sits outside it.
  const borderTop = parseFloat(containerStyle.borderTopWidth) || 0;
  const borderBottom = parseFloat(containerStyle.borderBottomWidth) || 0;
  const containerTop = containerRect.top + borderTop;
  const containerBottom = containerRect.bottom - borderBottom;
  // `scrollIntoView()` keeps an element's scroll margin, and this must too: an
  // option's `scroll-margin` leaves a gap the pane's own padding is not there
  // for, so a focused row never parks flush against the edge. Flush is not just
  // tight: the gap left by a flush landing is a fraction of a pixel either way,
  // so whether the row reads as inside its pane depends on the font metrics.
  const marginTop = Math.max(0, parseFloat(elementStyle.scrollMarginTop) || 0);
  const marginBottom = Math.max(0, parseFloat(elementStyle.scrollMarginBottom) || 0);
  // A scroll offset lands on a device pixel, so an element placed exactly on
  // the scrollport's edge can end a fraction of a pixel outside it. Round away
  // from the edge: the element ends inside, never clipped by a fraction.
  if (block === "nearest") {
    const visibleTop = containerTop + marginTop;
    const visibleBottom = containerBottom - marginBottom;
    if (elementRect.top >= visibleTop && elementRect.bottom <= visibleBottom) return false;
    container.scrollTop = elementRect.top < visibleTop
      ? Math.floor(elementRect.top - marginTop - containerTop + container.scrollTop)
      : Math.ceil(elementRect.bottom + marginBottom - containerBottom + container.scrollTop);
    return true;
  }

  container.scrollTop = Math.max(0, Math.floor(elementRect.top - marginTop - containerTop + container.scrollTop));
  return true;
}

/**
 * Scroll an element inside its nearest vertical scroll container.
 *
 * `scrollIntoView()` also scrolls every ancestor, including the document. The
 * app is a fixed 100dvh shell whose panes own their scrolling, so a heading
 * jump or a "back to section" link must move the pane and never the document:
 * the document may be panned while a page is pinch-zoomed, and moving it would
 * take the composer and the top bar with it.
 *
 * This is the menu behavior: a completion list moves only its own list. In-app
 * navigation through nested scroll areas uses `scrollIntoNestedContainers()`.
 *
 * The document is deliberately excluded; without a pane to scroll this returns
 * false and leaves the page where it is.
 */
export function scrollIntoNearestContainer(
  element: HTMLElement,
  block: ScrollBlock = "start",
): boolean {
  const [pane] = scrollPanesAround(element, true);
  if (!pane) return false;
  return scrollPaneToElement(pane.element, pane.style, element, block);
}

/**
 * Scroll every in-app scroll container around an element, innermost first, so
 * a target stays visible in each one. A capped user message can hold a footnote
 * inside its own scrollport, itself inside the transcript's; scrolling only the
 * message leaves the target below the transcript's edge.
 *
 * The inner pane moves first: scrolling an outer pane afterwards shifts the
 * inner pane and the target by the same distance, so the inner scroll remains
 * valid. The document is never scrolled, for the pinch-zoom reason above.
 */
export function scrollIntoNestedContainers(
  element: HTMLElement,
  block: ScrollBlock = "start",
): boolean {
  const panes = scrollPanesAround(element);
  let scrolled = false;
  for (const pane of panes) {
    if (scrollPaneToElement(pane.element, pane.style, element, block)) scrolled = true;
  }
  return scrolled;
}
