import type { Terminal } from "@xterm/xterm";

// Full-width and CJK punctuation (，。、：；！？（）【】「」《》“”…, the ideographic space). Chinese
// text puts it right after an address with no space between, and xterm's own pattern takes it,
// and the words after it, into the link (after a port, the address then fails to parse: no link).
const CJK_PUNCTUATION = "\\u2018-\\u201f\\u2026\\u3000-\\u303f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65";

/** `@xterm/addon-web-links`' default pattern, ending also at full-width punctuation. */
export const TERMINAL_URL_REGEX = new RegExp(
  `(https?|HTTPS?):[/]{2}[^\\s"'!*(){}|\\\\^<>\`${CJK_PUNCTUATION}]*[^\\s"':,.!?{}|\\\\^~\\[\\]\`()<>${CJK_PUNCTUATION}]`,
);

/**
 * Opens a plain address the terminal printed in a new tab. xterm calls it on any button's
 * release over the link, also one that ended a selection; and a program that turned on mouse
 * reporting gets the click itself, unless Shift hands it back to the terminal, as it does for
 * selecting. The address opens at once: the addon's default opens an empty window and sets its
 * address afterwards, which some web views do not follow.
 */
export function terminalLinkHandler(terminal: Pick<Terminal, "hasSelection" | "modes">) {
  return (event: MouseEvent, uri: string) => {
    if (event.button !== 0 || terminal.hasSelection()) return;
    if (terminal.modes.mouseTrackingMode !== "none" && !event.shiftKey) return;
    if (!/^https?:\/\//i.test(uri)) return;
    window.open(uri, "_blank", "noopener,noreferrer");
  };
}
