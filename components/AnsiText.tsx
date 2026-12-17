"use client";

import { useMemo } from "react";
import { AnsiUp } from "ansi_up";
import { resolveTuiCursorMarkers, splitReverseVideo, wrapTerminalCells } from "@/lib/ansi";

/**
 * Renders ANSI SGR escape sequences (as emitted by pi extension widgets such
 * as pi-lens / nano-context / rpiv-todo) as colored/styled HTML.
 *
 * Uses the battle-tested `ansi_up` library, which supports the full SGR
 * set (16/256/24-bit colors, bold/italic/underline/strikethrough, links,
 * reset codes) so any extension's widget output renders faithfully.
 * `ansi_up` escapes HTML entities by default, so widget text cannot inject
 * markup.
 *
 * The 16 palette colors (also 256-color indices 0-15) render as classes, drawn
 * in the app's light or dark scheme (`--ansi-*` in app/globals.css): extension
 * UI is themed with them, and one rendering must read on every app theme.
 * 256-color and 24-bit colors stay the exact color asked for.
 *
 * OSC 8 hyperlinks open in a new tab, like the links in chat Markdown, so a
 * click never navigates away from the session (#1374). `ansi_up` only emits
 * http(s) links, and with HTML escaped, `<a href="` can only come from it.
 *
 * ansi_up ignores reverse video (SGR 7), which is how a terminal input draws its
 * cursor: pi-tui's fake cursor and inputs that write `\x1b[7m` themselves. A
 * reversed run comes out of `splitReverseVideo()` with its colours already on
 * the other plane, and `.ansi-reverse` swaps the default ones.
 *
 * `cells` is for text laid out in pi's terminal columns (panels, widgets, a
 * header or footer): each non-ASCII character then takes exactly its columns.
 */

export function AnsiText({ text, cells = false }: { text: string; cells?: boolean }) {
  const html = useMemo(() => {
    const ansiUp = new AnsiUp();
    ansiUp.use_classes = true;
    let html = "";
    // One AnsiUp for every run: it carries the colours and styles from one run to the next.
    for (const run of splitReverseVideo(resolveTuiCursorMarkers(text))) {
      const part = ansiUp.ansi_to_html(run.text);
      html += run.reverse && part ? `<span class="ansi-reverse">${part}</span>` : part;
    }
    html = html.replaceAll('<a href="', '<a target="_blank" rel="noopener noreferrer" href="');
    return cells ? wrapTerminalCells(html) : html;
  }, [text, cells]);
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
}
