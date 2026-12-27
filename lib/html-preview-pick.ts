// Picking an element in the HTML preview. The preview route tags every start
// tag of a page with the source lines the element spans (`data-pi-l="12-18"`),
// found by parse5, which builds the tree as the browser does: comments, raw
// text, attribute values holding `>`, implied end tags and table fostering
// all land where the browser puts them. Matching elements to tags by their
// order instead goes silently wrong.
//
// `HTML_PREVIEW_PICK_SCRIPT` runs in the page ahead of its own scripts. It
// moves each tag's lines into a private map as the parser inserts the element
// and removes the attribute, so the page's scripts, `outerHTML` and selectors
// do not see it; a `<template>`'s content keeps its attributes until a clone
// of it enters the document. In pick mode it outlines the element under the
// pointer and reports a click to the viewer (lib/html-preview-pick-client.ts).
// An element a script made has no lines and resolves to its nearest tagged
// ancestor.
import { parse } from "parse5";
import { PICK_CANCEL, PICK_DONE, PICK_HELLO, PICK_READY, PICK_SET } from "./html-preview-pick-client";

export const HTML_PICK_ATTRIBUTE = "data-pi-l";

interface Located {
  tagName?: string;
  childNodes?: Located[];
  content?: Located;
  sourceCodeLocation?: {
    startLine: number;
    endLine: number;
    endOffset: number;
    startTag?: { startOffset: number; endOffset: number; endLine: number };
    endTag?: { endLine: number };
  } | null;
}

function lineBreaks(text: string): number {
  return (text.match(/\r\n?|\n/g) ?? []).length;
}

/**
 * The line breaks an element that ends at `end` with no end tag of its own does
 * not count: those in the blanks, `</body>` and `</html>` before that place.
 */
function trailingLineBreaks(html: string, end: number): number {
  let from = end;
  for (;;) {
    while (from > 0 && /\s/.test(html[from - 1])) from--;
    if (html[from - 1] !== ">") break;
    const open = html.lastIndexOf("<", from - 1);
    if (open < 0 || !/^<\/(?:body|html)\s*>$/i.test(html.slice(open, from))) break;
    from = open;
  }
  return lineBreaks(html.slice(from, end));
}

/**
 * The page with each element's source lines on its start tag. The text is the
 * page's bytes read as latin1, so offsets are bytes and the attribute, being
 * ASCII, leaves any ASCII-compatible encoding intact around it.
 */
export function tagHtmlSourceLines(html: string): string {
  if (!html) return html;
  const document = parse(html, { sourceCodeLocationInfo: true }) as unknown as Located;
  const inserts = new Map<number, string>();
  // Tags left open nest one level each and all end at the same place, so a log
  // with an unclosed `<span>` a line is thousands deep: the walk keeps its own
  // stack, and each end is looked at once.
  const trailing = new Map<number, number>();
  const trailingAt = (end: number) => {
    let breaks = trailing.get(end);
    if (breaks === undefined) trailing.set(end, breaks = trailingLineBreaks(html, end));
    return breaks;
  };
  const stack: Located[] = [document];
  for (let node = stack.pop(); node; node = stack.pop()) {
    const location = node.sourceCodeLocation;
    if (node.tagName && location?.startTag) {
      // An element closed by an implied end tag ends where the next token
      // starts, often at the start of a later line, or past the `</body>`
      // that closed it.
      const endLine = location.endTag
        ? location.endTag.endLine
        : Math.max(location.startTag.endLine, location.endLine - trailingAt(location.endOffset));
      const lines = endLine > location.startLine ? `${location.startLine}-${endLine}` : String(location.startLine);
      // The name as written: parse5 renames some (`<image>` becomes `img`).
      const written = /^<[^\s/>]+/.exec(html.slice(location.startTag.startOffset, location.startTag.endOffset));
      const at = written ? location.startTag.startOffset + written[0].length : -1;
      // A reopened formatting element shares its tag with the first one.
      if (at > 0 && !inserts.has(at)) inserts.set(at, ` ${HTML_PICK_ATTRIBUTE}="${lines}"`);
    }
    // Popped in document order: the children, then a template's content.
    if (node.content) stack.push(node.content);
    const children = node.childNodes ?? [];
    for (let index = children.length - 1; index >= 0; index--) stack.push(children[index]);
  }
  if (inserts.size === 0) return html;
  const offsets = [...inserts.keys()].sort((a, b) => a - b);
  const parts: string[] = [];
  let from = 0;
  for (const offset of offsets) {
    parts.push(html.slice(from, offset), inserts.get(offset)!);
    from = offset;
  }
  parts.push(html.slice(from));
  return parts.join("");
}

/** Runs in the previewed page, right after the storage shim. */
export const HTML_PREVIEW_PICK_SCRIPT = `<script data-pi-web-polyfill="pick">
(function() {
  var ATTR = ${JSON.stringify(HTML_PICK_ATTRIBUTE)};
  var lines = new WeakMap();
  function take(el) {
    var value = el.getAttribute(ATTR);
    if (value === null) return;
    lines.set(el, value);
    el.removeAttribute(ATTR);
  }
  function sweep(root) {
    if (!root || root.nodeType !== 1) return;
    take(root);
    var tagged = root.querySelectorAll("[" + ATTR + "]");
    for (var i = 0; i < tagged.length; i++) take(tagged[i]);
  }
  sweep(document.documentElement);
  new MutationObserver(function(records) {
    for (var i = 0; i < records.length; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) sweep(added[j]);
    }
  }).observe(document, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", function() { sweep(document.documentElement); });

  function source(node) {
    while (node) {
      if (node.nodeType === 1) {
        var value = lines.get(node) || node.getAttribute(ATTR);
        if (value) return { el: node, lines: value };
      }
      node = node.parentNode || node.host;
    }
    return null;
  }
  function target(event) {
    var path = event.composedPath ? event.composedPath() : [event.target];
    for (var i = 0; i < path.length; i++) if (path[i] && path[i].nodeType === 1) return path[i];
    return null;
  }

  var on = false, host = null, box = null, label = null, shown = null;
  function overlay() {
    if (host) return;
    host = document.createElement("pi-web-pick");
    host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
    var root = host.attachShadow({ mode: "closed" });
    root.innerHTML = '<style>'
      + '.box{position:fixed;box-sizing:border-box;border:2px solid #2563eb;background:rgba(37,99,235,.12);border-radius:2px;display:none}'
      + '.tag{position:fixed;font:11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;background:#1e3a8a;padding:0 5px;border-radius:3px;white-space:nowrap;display:none}'
      + '</style><div class="box"></div><div class="tag"></div>';
    box = root.querySelector(".box");
    label = root.querySelector(".tag");
    document.documentElement.appendChild(host);
  }
  function name(el) {
    var text = el.localName;
    // Not el.id: a form's field named "id" takes that property's place.
    var id = el.getAttribute("id");
    if (id) text += "#" + id;
    var cls = typeof el.className === "string" ? el.className.trim().split(/\\s+/)[0] : "";
    if (cls) text += "." + cls;
    return text;
  }
  function show(found) {
    shown = found;
    if (!host) return;
    if (!found) { box.style.display = "none"; label.style.display = "none"; return; }
    var rect = found.el.getBoundingClientRect();
    box.style.cssText = "display:block;left:" + rect.left + "px;top:" + rect.top + "px;width:" + rect.width + "px;height:" + rect.height + "px";
    label.textContent = name(found.el) + "  L" + found.lines.replace("-", "\\u2013");
    var top = rect.top >= 18 ? rect.top - 18 : Math.min(rect.bottom + 2, innerHeight - 18);
    label.style.cssText = "display:block;top:" + Math.max(0, top) + "px";
    label.style.left = Math.max(0, Math.min(rect.left, innerWidth - label.offsetWidth)) + "px";
  }
  function setOn(next) {
    on = next;
    if (on) { overlay(); show(shown); return; }
    if (host) host.remove();
    host = box = label = shown = null;
  }

  addEventListener("message", function(event) {
    if (event.source !== parent || parent === window || !event.data) return;
    var type = event.data.type;
    if (type === ${JSON.stringify(PICK_HELLO)}) parent.postMessage({ type: ${JSON.stringify(PICK_READY)} }, "*");
    else if (type === ${JSON.stringify(PICK_SET)}) setOn(!!event.data.on);
    else return;
    event.stopImmediatePropagation();
  }, true);

  // Registered before the page's own scripts run, so in pick mode these come
  // first and the page never sees the pointer.
  function hover(event) {
    if (!on) return;
    var el = target(event);
    show(el ? source(el) : null);
  }
  addEventListener("pointermove", hover, true);
  addEventListener("pointerover", hover, true);
  addEventListener("scroll", function() { if (on && shown) show(shown); }, true);
  addEventListener("resize", function() { if (on && shown) show(shown); });
  ["pointerdown", "pointerup", "mousedown", "mouseup", "dblclick", "auxclick", "contextmenu", "touchstart", "touchend", "submit"].forEach(function(type) {
    addEventListener(type, function(event) {
      if (!on) return;
      event.stopImmediatePropagation();
      // A touch's default makes the click that picks.
      if (type !== "touchstart" && type !== "touchend") event.preventDefault();
      if (type === "pointerdown") hover(event);
    }, { capture: true, passive: false });
  });
  addEventListener("click", function(event) {
    if (!on) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    var el = target(event);
    var found = el ? source(el) : null;
    parent.postMessage({ type: ${JSON.stringify(PICK_DONE)}, lines: found ? found.lines : null, page: location.pathname, keep: event.shiftKey }, "*");
  }, true);
  addEventListener("keydown", function(event) {
    if (!on || event.key !== "Escape") return;
    event.stopImmediatePropagation();
    event.preventDefault();
    parent.postMessage({ type: ${JSON.stringify(PICK_CANCEL)} }, "*");
  }, true);
})();
</script>`;
