"use client";

import { memo, useEffect, useState } from "react";
import { useTerminalColumns } from "@/hooks/useTerminalColumns";
import { isBlankAnsiLine, stripAnsi } from "@/lib/ansi";
import type { ExtensionStatusItem, ExtensionWidgetItem } from "@/lib/types";
import { AnsiText } from "./AnsiText";
import { ExtensionWidgets } from "./ExtensionWidgets";

/**
 * `ctx.ui.setStatus("command:/mode toggle", "Build")` shows "Build" as a button
 * that sends `/mode toggle`. The command lives in the key because setStatus has
 * no room for it, and Pi's own footer prints only the text, so the same status
 * is still plain text there.
 */
export const EXTENSION_STATUS_COMMAND_PREFIX = "command:";

/** The slash command a status key asks for, or null for an ordinary status. */
export function extensionStatusCommand(key: string): string | null {
  if (!key.startsWith(EXTENSION_STATUS_COMMAND_PREFIX)) return null;
  const command = key.slice(EXTENSION_STATUS_COMMAND_PREFIX.length).trim();
  return command.length > 1 && command.startsWith("/") ? command : null;
}

export function sanitizeExtensionStatusText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\t/g, " ").replace(/ +/g, " ").trim())
    .join("\n")
    .trim();
}

function sortedStatuses(statuses: ExtensionStatusItem[]): ExtensionStatusItem[] {
  return [...statuses].sort((a, b) => a.key.localeCompare(b.key));
}

export function formatExtensionStatusLine(statuses: ExtensionStatusItem[]): string {
  return sortedStatuses(statuses)
    .map(({ text }) => sanitizeExtensionStatusText(text))
    .join(" ");
}

type StatusCell =
  | { kind: "text"; text: string }
  | { kind: "command"; command: string; label: string };

/**
 * One cell per status, in key order. A status with nothing visible to show has no cell.
 *
 * Under a custom footer (`ctx.ui.setFooter()`) only the command buttons remain: the statuses
 * are the last line of pi's own footer, which the custom one replaces, so it is the footer
 * that prints them now (it reads them from `footerData`). A button is the page's, and a
 * footer's text cannot stand in for it.
 */
export function buildExtensionStatusCells(
  statuses: ExtensionStatusItem[],
  options: { customFooter?: boolean } = {},
): StatusCell[] {
  const cells: StatusCell[] = [];
  for (const item of sortedStatuses(statuses)) {
    const text = sanitizeExtensionStatusText(item.text);
    const command = extensionStatusCommand(item.key);
    if (options.customFooter && !command) continue;
    if (command) {
      const label = stripAnsi(text).replace(/\s+/g, " ").trim();
      cells.push({ kind: "command", command, label: label || command });
    } else if (stripAnsi(text).trim()) {
      cells.push({ kind: "text", text });
    }
  }
  return cells;
}

const FOOTER_RESIZE_DELAY_MS = 120;

/**
 * The lines of an extension's `ctx.ui.setFooter()` component, the shelf's last row. pi renders its
 * footer to the terminal's width; here the bar is the terminal, so it reports the columns it holds
 * and a phone gets a footer laid out for them instead of 92 columns cut off at the edge.
 */
function ExtensionFooter({ text, onResize }: { text: string; onResize?: (columns: number) => void }) {
  const [element, setElement] = useState<HTMLPreElement | null>(null);
  // The footer stretches to the shelf, so its width is the page's, never its lines'.
  const columns = useTerminalColumns(element, element?.parentElement ?? null);
  useEffect(() => {
    if (columns === null || !onResize) return;
    // A window dragged narrower reports once it settles, not on every column it passes.
    const timer = setTimeout(() => onResize(columns), FOOTER_RESIZE_DELAY_MS);
    // Every page of a session shares its footer: the one brought to the front draws it to its width.
    const reportAgain = () => onResize(columns);
    window.addEventListener("focus", reportAgain);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", reportAgain);
    };
  }, [columns, onResize]);
  return (
    <pre ref={setElement} className="extension-footer">
      <AnsiText text={text} cells />
    </pre>
  );
}

/** The lines of an extension's `ctx.ui.setHeader()` component, at the top of the transcript. */
export const ExtensionHeader = memo(function ExtensionHeader({ lines }: { lines: string[] | null }) {
  if (!lines || lines.every(isBlankAnsiLine)) return null;
  return (
    <pre className="extension-header">
      <AnsiText text={lines.join("\n")} cells />
    </pre>
  );
});

export function ExtensionStatusBar({
  statuses,
  widgets = [],
  widgetPlacement,
  footer = null,
  onFooterResize,
  onCommand,
  commandsDisabled = false,
}: {
  statuses: ExtensionStatusItem[];
  widgets?: ExtensionWidgetItem[];
  /** Only widgets with this placement render; statuses and footer stay below. */
  widgetPlacement?: ExtensionWidgetItem["placement"];
  /** The lines of an extension's custom footer, `null` without one. */
  footer?: string[] | null;
  /** The footer holds this many terminal columns: the server renders it again to fit them. */
  onFooterResize?: (columns: number) => void;
  /** Sends the command of a `command:` status; without it those buttons stay disabled. */
  onCommand?: (command: string) => void;
  commandsDisabled?: boolean;
}) {
  const placedWidgets = widgetPlacement
    ? widgets.filter((widget) => widget.placement === widgetPlacement)
    : widgets;
  const cells = widgetPlacement === "aboveEditor"
    ? []
    : buildExtensionStatusCells(statuses, { customFooter: footer !== null });
  // A footer that draws nothing takes no room, as in pi's TUI.
  const footerText = widgetPlacement !== "aboveEditor" && footer && !footer.every(isBlankAnsiLine) ? footer.join("\n") : null;
  if (cells.length === 0 && placedWidgets.length === 0 && !footerText) return null;

  const hasCommands = cells.some((cell) => cell.kind === "command");
  const plainStatusLine = cells
    .map((cell) => (cell.kind === "text" ? stripAnsi(cell.text) : cell.label))
    .join(" ");

  const statusLine = cells.length > 0 ? (
    <div
      role="status"
      className="extension-status-line"
      aria-label={plainStatusLine}
      title={plainStatusLine}
    >
      <span className="extension-status-text">
        {cells.map((cell, index) => cell.kind === "text" ? (
          <span key={index} className="extension-status-item">
            <AnsiText text={cell.text} />
          </span>
        ) : (
          <button
            key={index}
            type="button"
            className="extension-status-item extension-status-command"
            disabled={!onCommand || commandsDisabled}
            title={`${cell.label} · ${cell.command}`}
            aria-label={`${cell.label} (${cell.command})`}
            onClick={() => onCommand?.(cell.command)}
          >
            {cell.label}
          </button>
        ))}
      </span>
    </div>
  ) : null;

  return (
    <div
      className={`extension-status-shelf${placedWidgets.length > 0 ? " has-widgets" : ""}${cells.length > 0 ? " has-status" : ""}${hasCommands ? " has-commands" : ""}${footerText ? " has-footer" : ""}`}
    >
      {placedWidgets.length > 0 ? <ExtensionWidgets widgets={placedWidgets}>{statusLine}</ExtensionWidgets> : statusLine}
      {footerText && (
        <ExtensionFooter text={footerText} onResize={onFooterResize} />
      )}
    </div>
  );
}
