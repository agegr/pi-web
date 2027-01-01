"use client";

import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import { terminalFontSize, useChatAppearance } from "@/hooks/useChatAppearance";
import { useI18n } from "@/hooks/useI18n";
import { setTerminalTheme, useTerminalTheme } from "@/hooks/useTerminalTheme";
import { subscribeFontPreferences } from "@/hooks/useFontPreferences";
import { shortenPath } from "@/lib/display-path";
import { readFontWeight } from "@/lib/font-preferences";
import { createTerminalWriter, terminalRequest } from "@/lib/terminal-client";
import { terminalStream } from "@/lib/terminal-stream";
import { applyTerminalModifiers, terminalExtraKeySequence, type TerminalExtraKey } from "@/lib/terminal-extra-keys";
import { terminalLinkHandler, TERMINAL_URL_REGEX } from "@/lib/terminal-links";
import { TERMINAL_XTERM_THEMES } from "@/lib/terminal-theme";
import { attachTouchPaste, canReadClipboard, keepPasteOutOfTextarea } from "@/lib/terminal-touch-paste";
import { TerminalExtraKeys, useTerminalExtraKeysVisible, useTerminalModifiers } from "./TerminalExtraKeys";
import type { TerminalTab } from "./terminal-tab-state";

interface Props {
  tab: TerminalTab;
  active: boolean;
  onNew: () => void;
  onRestart: () => void;
  onClosed: () => void;
  onCloseError: () => void;
}

function shouldAutofocusTerminal() {
  // On touch devices, let a real tap focus xterm and open the software keyboard.
  // Programmatic focus can leave iOS focused without showing its keyboard.
  return window.matchMedia("(pointer: fine)").matches;
}

export function TerminalPanel({ tab, active, onNew, onRestart, onClosed, onCloseError }: Props) {
  const { t } = useI18n();
  const { id, cwd, restored } = tab;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const startRef = useRef<Promise<void>>(Promise.resolve());
  const writerRef = useRef<ReturnType<typeof createTerminalWriter> | null>(null);
  const detachRef = useRef(() => {});
  const callbacksRef = useRef({ onClosed, onCloseError });
  callbacksRef.current = { onClosed, onCloseError };
  const activeRef = useRef(active);
  activeRef.current = active;
  const wasActiveRef = useRef(active);
  const [status, setStatus] = useState<"connecting" | "ready" | "exited" | "error">("connecting");
  const [error, setError] = useState<string | null>(null);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);
  const { modifiers, consumeModifiers, toggleModifier } = useTerminalModifiers();
  const showExtraKeys = useTerminalExtraKeysVisible();
  const { preference, theme, nextPreference } = useTerminalTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const fontSize = terminalFontSize(useChatAppearance().fontSize);
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const refitRef = useRef<() => void>(() => {});

  const sendExtraKey = (key: TerminalExtraKey) => {
    const terminal = terminalRef.current;
    if (!terminal) return;
    const sequence = terminalExtraKeySequence(key, consumeModifiers(), terminal.modes.applicationCursorKeysMode);
    terminal.input(sequence, true);
  };

  // The extra keys' Paste key. iOS shows its own Paste button first; dismissing it rejects.
  const pasteFromClipboard = () => {
    void navigator.clipboard.readText().then((text) => {
      if (text) terminalRef.current?.paste(text);
    }, () => {});
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let detach = () => {};
    let offset: number | undefined;
    let connected = false;
    let exited = false;
    let inputFailed = false;
    // Each connection's first output is history: what the shell printed before this page
    // connected. xterm answers the questions in it again (cursor position, colours, device
    // attributes) and the programs that asked have gone, so the shell would take the answers
    // as typing. Nothing xterm emits is sent while history is being drawn. A shell this panel
    // just started has had no page yet: it may still be waiting for the answer (fish 4.1+ asks
    // for the device attributes at startup), so its first output is answered.
    let awaitingHistory = false;
    let drawingHistory = 0;
    setStatus("connecting");
    setError(null);
    setExitCode(null);

    const readTerminalFont = () => {
      const style = getComputedStyle(container);
      return {
        fontFamily: style.getPropertyValue("--font-mono").trim() || "monospace",
        // Base weights stop at 600, so xterm's default bold (700) stays heavier.
        fontWeight: readFontWeight(style.getPropertyValue("--font-mono-weight")),
      };
    };
    const terminal = new Terminal({
      cursorBlink: true,
      ...readTerminalFont(),
      fontSize: fontSizeRef.current,
      lineHeight: 1.25,
      scrollback: 8000,
      // Off on purpose: xterm's screen-reader mode drops text an IME commits as
      // `insertText` (xtermjs/xterm.js#3679), and that is how a Chinese IME types its
      // punctuation; characters that go through a composition arrive either way.
      // Revisit when xterm fixes it (#5835, #6354).
      screenReaderMode: false,
      disableStdin: true,
      theme: TERMINAL_XTERM_THEMES[themeRef.current],
    });
    terminalRef.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.loadAddon(new WebLinksAddon(terminalLinkHandler(terminal), { urlRegex: TERMINAL_URL_REGEX }));
    terminal.open(container);
    if (activeRef.current && (!restored || reconnectKey > 0) && shouldAutofocusTerminal()) terminal.focus();
    const screen = terminal.element?.querySelector<HTMLElement>(".xterm-screen");
    const detachTouchPaste = terminal.element && screen && terminal.textarea && window.matchMedia("(any-pointer: coarse)").matches
      ? attachTouchPaste(terminal.element, screen, terminal.textarea)
      : () => {};
    const detachPasteGuard = terminal.textarea ? keepPasteOutOfTextarea(terminal.textarea) : () => {};
    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && key === "v") return false;
      if ((event.ctrlKey || event.metaKey) && key === "c" && terminal.hasSelection()) return false;
      return true;
    });

    const writer = createTerminalWriter(id, (reason) => {
      // Keys typed as the shell ended have nowhere to go; that is no error.
      if (disposed || exited) return;
      inputFailed = true;
      terminal.options.disableStdin = true;
      setError(reason.message);
      setStatus("error");
    });
    writerRef.current = writer;
    const onData = terminal.onData((data) => {
      if (connected && !exited && !inputFailed && !drawingHistory) writer.write(applyTerminalModifiers(data, consumeModifiers()));
    });
    // xterm pauses its renderer while the terminal is off screen (a closed file panel, another tab).
    // Fitted to fewer rows then, it still scrolls by the old row count, lands above the last line,
    // takes that for the user scrolling up and stops following the output. So nothing is fitted off
    // screen: the terminal is fitted when it is back.
    let onScreen = true;
    let returnFrame = 0;
    const fitAndResize = () => {
      if (!onScreen || !container.offsetWidth || !container.offsetHeight) return;
      fit.fit();
    };
    const visibilityObserver = new IntersectionObserver((entries) => {
      onScreen = entries[entries.length - 1].isIntersecting;
      cancelAnimationFrame(returnFrame);
      // By the next frame xterm's own observer, told in the same turn, has resumed the renderer.
      if (onScreen) returnFrame = requestAnimationFrame(fitAndResize);
    });
    // The element xterm itself observes.
    visibilityObserver.observe(screen ?? container);
    const onResize = terminal.onResize(({ cols, rows }) => {
      if (!connected || exited || inputFailed) return;
      writer.resize(Math.max(2, cols), Math.max(2, rows));
    });
    refitRef.current = fitAndResize;
    const resizeObserver = new ResizeObserver(fitAndResize);
    resizeObserver.observe(container);
    const updateFont = () => {
      if (disposed) return;
      const font = readTerminalFont();
      terminal.options.fontFamily = font.fontFamily;
      terminal.options.fontWeight = font.fontWeight;
      fitAndResize();
    };
    const unsubscribeFonts = subscribeFontPreferences(updateFont);

    const connect = () => {
      if (disposed || exited) return;
      detach();
      detach = terminalStream.subscribe(id, {
        offset: () => offset,
        event: (event) => {
          if (event.type === "output") {
            const history = awaitingHistory;
            awaitingHistory = false;
            if (event.reset) terminal.reset();
            else if (offset !== undefined && event.offset <= offset) return;
            if (history && event.data) {
              drawingHistory += 1;
              terminal.write(event.data, () => { drawingHistory -= 1; });
            } else {
              terminal.write(event.data);
            }
            offset = event.offset;
          } else {
            connected = false;
            terminal.options.disableStdin = true;
            detach();
            if (event.type === "missing") {
              setStatus("error");
              return;
            }
            exited = true;
            setError(null);
            setExitCode(event.type === "exit" ? event.exitCode : null);
            setStatus("exited");
          }
        },
        open: () => {
          // Also runs when the stream comes back after it dropped.
          awaitingHistory = restored || reconnectKey > 0 || offset !== undefined;
          connected = true;
          if (inputFailed) return;
          terminal.options.disableStdin = false;
          setStatus("ready");
          fitAndResize();
          writer.resize(Math.max(2, terminal.cols), Math.max(2, terminal.rows));
        },
        down: () => {
          if (disposed || exited) return;
          connected = false;
          terminal.options.disableStdin = true;
          if (!inputFailed) setStatus("connecting");
        },
      });
      detachRef.current = () => detach();
    };

    startRef.current = (async () => {
      fitAndResize();
      if (restored || reconnectKey > 0) {
        // Restoring a tab must never silently launch a replacement shell.
        await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`);
      } else {
        await terminalRequest("/api/terminal", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, cwd, cols: terminal.cols, rows: terminal.rows }),
        });
      }
      connect();
    })().catch((reason: Error) => {
      if (disposed) return;
      setError(reason.message);
      setStatus("error");
    });

    return () => {
      disposed = true;
      detach();
      void writer.stop();
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      cancelAnimationFrame(returnFrame);
      unsubscribeFonts();
      onData.dispose();
      onResize.dispose();
      detachTouchPaste();
      detachPasteGuard();
      terminal.dispose();
      terminalRef.current = null;
      refitRef.current = () => {};
    };
  }, [id, cwd, restored, reconnectKey, consumeModifiers]);

  useEffect(() => {
    if (terminalRef.current) terminalRef.current.options.theme = TERMINAL_XTERM_THEMES[theme];
  }, [theme]);

  useEffect(() => {
    const terminal = terminalRef.current;
    if (!terminal || terminal.options.fontSize === fontSize) return;
    // A refit sends the new cols/rows to the shell through onResize, as a font change does; off
    // screen it waits until the terminal is back.
    terminal.options.fontSize = fontSize;
    refitRef.current();
  }, [fontSize]);

  useEffect(() => {
    const becameActive = active && !wasActiveRef.current;
    wasActiveRef.current = active;
    if (becameActive && shouldAutofocusTerminal()) terminalRef.current?.focus();
  }, [active]);

  useEffect(() => {
    if (!tab.closing) return;
    let cancelled = false;
    if (terminalRef.current) terminalRef.current.options.disableStdin = true;
    void (async () => {
      await startRef.current;
      // Off the page's stream first, so the shell's end is not shown as an exit.
      detachRef.current();
      await writerRef.current?.stop();
      await terminalRequest(`/api/terminal/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true });
      if (!cancelled) callbacksRef.current.onClosed();
    })().catch((reason: Error) => {
      if (cancelled) return;
      setError(reason.message);
      setStatus("error");
      callbacksRef.current.onCloseError();
    });
    return () => { cancelled = true; };
  }, [id, tab.closing]);

  const themeLabel = nextPreference === "light" ? "terminal.lightTheme" : nextPreference === "dark" ? "terminal.darkTheme" : "terminal.autoTheme";

  return (
    <section className="terminal-panel" data-terminal-theme={theme} aria-label={t("terminal.title")}>
      <header className="terminal-panel-header">
        <span className="terminal-panel-path" title={cwd}><span>{shortenPath(cwd)}</span></span>
        <span className={`terminal-status-dot is-${status}`} title={t(`terminal.${status}`)} />
        <div className="terminal-panel-actions">
          {status === "error" && (
            <button type="button" onClick={() => setReconnectKey((key) => key + 1)} disabled={Boolean(tab.closing)} title={t("terminal.reconnect")} aria-label={t("terminal.reconnect")}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2" />
              </svg>
            </button>
          )}
          <button type="button" onClick={() => setTerminalTheme(nextPreference)} title={t(themeLabel)} aria-label={t(themeLabel)}>
            {preference === "light" ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : preference === "dark" ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" />
              </svg>
            )}
          </button>
          <button type="button" onClick={onNew} title={t("terminal.new")} aria-label={t("terminal.new")}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
          <button type="button" onClick={onRestart} disabled={Boolean(tab.closing)} title={t("terminal.restart")} aria-label={t("terminal.restart")}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 11a8 8 0 1 0-2.34 5.66" /><polyline points="20 4 20 11 13 11" />
            </svg>
          </button>
        </div>
      </header>
      <div>
        {error && <div className="terminal-panel-error" role="alert">{error}</div>}
        {status === "exited" && <div className="terminal-panel-exit" role="status">{exitCode === null ? t("terminal.exited") : t("terminal.exitCode", { code: exitCode })}</div>}
      </div>
      <div className="terminal-xterm"><div ref={containerRef} className="terminal-xterm-host" /></div>
      {showExtraKeys && <TerminalExtraKeys modifiers={modifiers} onKey={sendExtraKey} onToggleModifier={toggleModifier} onPaste={canReadClipboard() ? pasteFromClipboard : undefined} />}
    </section>
  );
}
