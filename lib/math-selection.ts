/**
 * Selected text with each KaTeX formula as its TeX source once. KaTeX renders a
 * formula twice, as hidden MathML for screen readers and as visible glyphs, and
 * the browser's own selection text holds both ("𝐸\n=\n𝑚…E=mc \n2").
 */

/** A formula's TeX in the delimiters the chat renders: `$…$` inline, `$$…$$` on lines of its own for display. */
export function texWithDelimiters(tex: string, display: boolean): string {
  return display ? `$$\n${tex}\n$$` : `$${tex}$`;
}

function closestFormula(node: Node): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  const katex = element?.closest(".katex");
  return katex ? katex.closest(".katex-display") ?? katex : null;
}

/**
 * The text and HTML of `range` with every formula in it as its TeX; a range
 * that starts or ends inside a formula takes the whole formula. Null when the
 * range holds none, so text without math stays the browser's own.
 */
export function selectionWithTex(range: Range): { text: string; html: string } | null {
  const ancestor = range.commonAncestorContainer;
  const scope = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (!scope || (!scope.closest(".katex") && !scope.querySelector(".katex"))) return null;
  const whole = range.cloneRange();
  // A boundary on a formula's edge with none of it selected (a triple click
  // ends at the next block's start) leaves it out.
  const start = closestFormula(whole.startContainer);
  if (start) {
    const part = whole.cloneRange();
    part.setEndAfter(start);
    if (part.toString()) whole.setStartBefore(start);
    else whole.setStartAfter(start);
  }
  const end = closestFormula(whole.endContainer);
  if (end) {
    const part = whole.cloneRange();
    part.setStartBefore(end);
    if (part.toString()) whole.setEndAfter(end);
    else whole.setEndBefore(end);
  }
  const fragment = whole.cloneContents();
  const formulas = fragment.querySelectorAll(".katex");
  if (!formulas.length) return null;
  for (const katex of formulas) {
    const tex = katex.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    if (tex == null) continue;
    const display = katex.parentElement?.classList.contains("katex-display") ? katex.parentElement : null;
    const source = document.createElement(display ? "div" : "span");
    if (display) source.style.whiteSpace = "pre-wrap";
    source.textContent = texWithDelimiters(tex, !!display);
    (display ?? katex).replaceWith(source);
  }
  // The page's own labels are no text to select: a formula's Copy button, or a message's
  // actions, which styles scoped to the transcript hide and the clone below stands outside of.
  fragment.querySelectorAll("button").forEach((button) => button.remove());

  // innerText lays the text out as the selection's own text does (a line per
  // block, a blank line after a paragraph), which needs the nodes rendered.
  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:-99999px;top:0";
  container.style.whiteSpace = getComputedStyle(scope).whiteSpace;
  container.append(fragment);
  document.body.append(container);
  // Nor is what the browser leaves out of a selection, such as a diff's line numbers.
  for (const element of [...container.querySelectorAll("*")]) {
    const style = getComputedStyle(element);
    if ((style.userSelect || style.webkitUserSelect) === "none") element.remove();
  }
  const text = container.innerText;
  container.remove();
  return { text, html: container.innerHTML };
}

/** The selection's text as `selectionWithTex()` reads it, or the browser's own. */
export function selectedText(selection: Selection): string {
  const range = selection.rangeCount ? selection.getRangeAt(0) : null;
  return (range && selectionWithTex(range)?.text) ?? selection.toString();
}

let installed = false;

/** Copies a selection holding formulas with their TeX; installed once KaTeX has loaded, since only then are there any. */
export function installMathCopy(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("copy", (event) => {
    // A field's own selection is no range of the page.
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    const selection = window.getSelection();
    if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
    const copied = selectionWithTex(selection.getRangeAt(0));
    if (!copied) return;
    event.clipboardData.setData("text/plain", copied.text);
    event.clipboardData.setData("text/html", copied.html);
    event.preventDefault();
  });
}
