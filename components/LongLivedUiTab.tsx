"use client";

import { useLayoutEffect, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { normalizeCustomPanelLines, stripAnsi } from "@/lib/ansi";
import { longLivedUiLabel, type LongLivedUiFeed, type LongLivedUiRequest } from "@/lib/long-lived-ui-feed";
import { applyTerminalModifiers, terminalExtraKeySequence, type TerminalExtraKey } from "@/lib/terminal-extra-keys";
import { AnsiText } from "./AnsiText";
import { CustomUiKeyInput } from "./CustomUiKeyInput";
import { PluginUiCard, showsPluginUiCard } from "./PluginUiCard";
import { TerminalExtraKeys, useTerminalExtraKeysVisible, useTerminalModifiers } from "./TerminalExtraKeys";

/** The largest and smallest font a long-lived UI is drawn in when it shrinks to fit. */
const FONT_PX = 13;
const MIN_FONT_PX = 9;

/** Terminal cells a line takes: East Asian wide and fullwidth characters take two. */
export function terminalColumns(line: string): number {
  let columns = 0;
  for (const char of line) {
    const code = char.codePointAt(0) ?? 0;
    columns += code >= 0x1100 && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿＀-￯]/u.test(char) ? 2 : 1;
  }
  return columns;
}

/**
 * The font size that fits `columns` terminal cells in the element's content box, between the
 * smallest and the usual size: the lines were drawn for a terminal of that width, and a
 * smaller font shows them whole where a narrower panel would cut them.
 */
function useFitTerminalFont(element: React.RefObject<HTMLElement | null>, columns: number): number {
  const [fontSize, setFontSize] = useState(FONT_PX);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = document.createElement("canvas").getContext("2d");
    const fit = () => {
      const style = getComputedStyle(node);
      const available = node.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (!measure || available <= 0) return;
      measure.font = `${FONT_PX}px ${style.fontFamily}`;
      const cell = measure.measureText("0").width / FONT_PX;
      if (!(cell > 0)) return;
      const fitted = Math.floor((available / (columns * cell)) * 10) / 10;
      setFontSize(Math.max(MIN_FONT_PX, Math.min(FONT_PX, fitted)));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element, columns]);
  return fontSize;
}

/**
 * A long-lived custom UI, a command's web card placed in the panel, in its right-panel tab: the
 * card fills the tab. A card that failed shows the extension's TUI lines instead, which keep
 * the keys while focused, take focus when the tab opens or is clicked, and on a phone get the
 * terminal's extra keys (arrows, Esc). The tab goes when the UI does.
 */
export function LongLivedUiTab({ feed, requestId }: { feed: LongLivedUiFeed; requestId: string }) {
  const request = useSyncExternalStore(
    feed.subscribe,
    () => feed.getRequests().find((item) => item.id === requestId) ?? null,
    () => null,
  );
  const cards = useSyncExternalStore(feed.subscribe, feed.getCards, feed.getCards);
  if (request && cards.sessionId && showsPluginUiCard(request, cards.fallbacks)) {
    return (
      <div className="long-lived-ui-tab" data-long-lived-ui={requestId} style={{ height: "100%", minHeight: 0, background: "var(--bg)" }}>
        <PluginUiCard
          sessionId={cards.sessionId}
          request={request}
          title={longLivedUiLabel(request.lines) || requestId}
          fill
          onAnswer={feed.handlers.answer}
          onMessage={feed.handlers.message}
          onFallBack={feed.handlers.fallBack}
        />
      </div>
    );
  }
  return <LongLivedUiLines feed={feed} requestId={requestId} request={request} />;
}

function LongLivedUiLines({ feed, requestId, request }: { feed: LongLivedUiFeed; requestId: string; request: LongLivedUiRequest | null }) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const linesRef = useRef<HTMLPreElement>(null);
  const [focused, setFocused] = useState(false);
  const displayLines = normalizeCustomPanelLines(request?.lines ?? []);
  const columns = Math.max(1, ...displayLines.map((line) => terminalColumns(stripAnsi(line))));
  const fontSize = useFitTerminalFont(linesRef, columns);
  // A phone's soft keyboard has no arrows or Esc, which most components navigate with.
  const showExtraKeys = useTerminalExtraKeysVisible();
  const { modifiers, consumeModifiers, toggleModifier } = useTerminalModifiers();
  const sendTyped = (data: string) => feed.send(requestId, applyTerminalModifiers(data, consumeModifiers()));
  const sendExtraKey = (key: TerminalExtraKey) => feed.send(requestId, terminalExtraKeySequence(key, consumeModifiers(), false));

  useEffect(() => {
    inputRef.current?.focus();
  }, [requestId]);

  if (!request) return null;
  return (
    <div
      className="long-lived-ui-tab"
      data-long-lived-ui={requestId}
      onClick={() => inputRef.current?.focus()}
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        background: "var(--bg)",
        boxShadow: focused ? "inset 0 0 0 1px var(--accent)" : undefined,
      }}
    >
      <CustomUiKeyInput ref={inputRef} onData={sendTyped} onFocusChange={setFocused} />
      <pre
        ref={linesRef}
        style={{
          flex: 1,
          minHeight: 0,
          margin: 0,
          padding: "12px 14px",
          overflow: "auto",
          color: "var(--text)",
          fontFamily: "var(--font-mono)",
          fontSize,
          lineHeight: 1.4,
          whiteSpace: "pre",
        }}
      >
        <AnsiText text={displayLines.join("\n")} />
      </pre>
      {showExtraKeys && <TerminalExtraKeys modifiers={modifiers} onKey={sendExtraKey} onToggleModifier={toggleModifier} enterKey />}
    </div>
  );
}
