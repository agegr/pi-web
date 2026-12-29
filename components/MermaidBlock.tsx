"use client";

import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { SyntaxHighlighterProps } from "react-syntax-highlighter";
import renderSyntaxNode from "react-syntax-highlighter/dist/esm/create-element";
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light";
import vs from "react-syntax-highlighter/dist/esm/styles/prism/vs";
import vscDarkPlus from "react-syntax-highlighter/dist/esm/styles/prism/vsc-dark-plus";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useTheme } from "@/hooks/useTheme";
import { useFoldInPlace } from "@/hooks/useFoldInPlace";
import { useI18n } from "@/hooks/useI18n";
import { useHighlightTurn } from "@/hooks/usePrismLanguages";
import { copyText } from "@/lib/clipboard";

interface MermaidBlockProps {
  code: string;
  isStreaming?: boolean;
  defaultPreview?: boolean;
}

const ZOOM_STEP = 0.25;
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;

export function downloadSvgFile(xml: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function downloadMermaidSvg(svg: SVGSVGElement): void {
  // Mermaid's HTML serialization can leave void tags such as <br> unclosed.
  downloadSvgFile(new XMLSerializer().serializeToString(svg), "mermaid-diagram.svg");
}

type RenderState =
  | { key: string; status: "loading" }
  | { key: string; status: "error" }
  | { key: string; status: "ready"; svg: string };

type MermaidApi = {
  initialize(config: {
    startOnLoad: boolean;
    securityLevel: "strict";
    suppressErrorRendering: boolean;
    theme: "dark" | "default";
  }): void;
  parse(code: string, options: { suppressErrors: boolean }): Promise<unknown>;
  render(id: string, code: string): Promise<{ svg: string }>;
};

const MERMAID_SVG_CACHE_LIMIT = 64;
const mermaidSvgCache = new Map<string, string>();
const mermaidInFlight = new Map<string, Promise<string>>();
let mermaidRenderQueue: Promise<unknown> = Promise.resolve();

async function loadMermaid(): Promise<MermaidApi> {
  const { default: mermaid } = await import("mermaid");
  return mermaid as unknown as MermaidApi;
}

/** Key for a Mermaid diagram's rendered SVG: theme plus source. */
export function mermaidSvgCacheKey(isDark: boolean, code: string): string {
  return `${isDark ? "dark" : "light"}\n${code}`;
}

export function getCachedMermaidSvg(key: string): string | undefined {
  return mermaidSvgCache.get(key);
}

export function cacheMermaidSvg(key: string, svg: string): void {
  if (mermaidSvgCache.has(key)) mermaidSvgCache.delete(key);
  mermaidSvgCache.set(key, svg);
  if (mermaidSvgCache.size > MERMAID_SVG_CACHE_LIMIT) {
    const oldest = mermaidSvgCache.keys().next().value;
    if (oldest !== undefined) mermaidSvgCache.delete(oldest);
  }
}

export function clearMermaidSvgCache(): void {
  mermaidSvgCache.clear();
  mermaidInFlight.clear();
  mermaidRenderQueue = Promise.resolve();
}

/**
 * Render a Mermaid diagram to SVG, reusing a cached SVG or an in-flight render
 * for the same theme + source. Initialize, parse and render are serialized on a
 * single queue because mermaid.initialize mutates shared theme configuration.
 */
export function renderMermaidSvg(code: string, isDark: boolean, getMermaid: () => Promise<MermaidApi> = loadMermaid): Promise<string> {
  const key = mermaidSvgCacheKey(isDark, code);
  const cached = mermaidSvgCache.get(key);
  if (cached !== undefined) {
    cacheMermaidSvg(key, cached);
    return Promise.resolve(cached);
  }
  const pending = mermaidInFlight.get(key);
  if (pending) return pending;

  const run = mermaidRenderQueue.then(async () => {
    const mermaid = await getMermaid();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: isDark ? "dark" : "default",
    });

    const parsed = await mermaid.parse(code, { suppressErrors: true });
    if (!parsed) throw new Error("Invalid Mermaid diagram");

    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? `mermaid-${crypto.randomUUID()}`
        : `mermaid-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const result = await mermaid.render(id, code);
    cacheMermaidSvg(key, result.svg);
    return result.svg;
  });

  mermaidRenderQueue = run.then(() => undefined, () => undefined);

  const tracked = run.finally(() => {
    if (mermaidInFlight.get(key) === tracked) {
      mermaidInFlight.delete(key);
    }
  });
  mermaidInFlight.set(key, tracked);
  return tracked;
}

export function MermaidBlock({ code, isStreaming, defaultPreview = false }: MermaidBlockProps) {
  const { isDark } = useTheme();
  const { t } = useI18n();
  const [showPreview, setShowPreview] = useState(defaultPreview);
  const currentKey = mermaidSvgCacheKey(isDark, code);
  const previewVisible = showPreview && !isStreaming;
  const cachedSvg = previewVisible ? mermaidSvgCache.get(currentKey) : undefined;
  const [renderState, setRenderState] = useState<RenderState | null>(() =>
    cachedSvg !== undefined ? { key: currentKey, status: "ready", svg: cachedSvg } : null,
  );
  const [zoomOpen, setZoomOpen] = useState(false);
  const previewRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!previewVisible) return;

    const hit = mermaidSvgCache.get(currentKey);
    if (hit !== undefined) {
      cacheMermaidSvg(currentKey, hit);
      setRenderState((previous) =>
        previous?.key === currentKey && previous.status === "ready" && previous.svg === hit
          ? previous
          : { key: currentKey, status: "ready", svg: hit },
      );
      return;
    }

    let cancelled = false;
    setRenderState({ key: currentKey, status: "loading" });

    renderMermaidSvg(code, isDark).then(
      (svg) => {
        if (!cancelled) setRenderState({ key: currentKey, status: "ready", svg });
      },
      () => {
        if (!cancelled) setRenderState({ key: currentKey, status: "error" });
      },
    );

    return () => {
      cancelled = true;
    };
  }, [code, currentKey, isDark, previewVisible]);

  const previewButton = useMemo(() => (
    <PreviewToggleButton
      isStreaming={isStreaming}
      previewVisible={previewVisible}
      onToggle={() => setShowPreview((v) => !v)}
      title={previewVisible ? t("i18n.showMermaidSource") : t("i18n.previewMermaid")}
    />
  ), [isStreaming, previewVisible, t]);

  if (!previewVisible) {
    return <CodeBlock code={code} lang="mermaid" headerAction={previewButton} isStreaming={isStreaming} />;
  }

  const readySvg =
    cachedSvg ?? (renderState?.key === currentKey && renderState.status === "ready" ? renderState.svg : undefined);
  const body = readySvg !== undefined ? (
      <>
        {!zoomOpen && (
          <button
            ref={previewRef}
            type="button"
            className="mermaid-block mermaid-preview-button"
            title={t("i18n.openMermaidViewer")}
            aria-label={t("i18n.openMermaidViewer")}
            onClick={() => setZoomOpen(true)}
            dangerouslySetInnerHTML={{ __html: readySvg }}
          />
        )}
        {zoomOpen && (
          <DiagramZoomDialog title={t("i18n.mermaidDiagram")} label={t("i18n.mermaidViewer")} onClose={() => setZoomOpen(false)}>
            <div dangerouslySetInnerHTML={{ __html: readySvg }} />
          </DiagramZoomDialog>
        )}
      </>
    ) : renderState?.key === currentKey && renderState.status === "error" ? (
      <div className="mermaid-block mermaid-block-error">{t("i18n.invalidMermaid")}</div>
    ) : (
      <div className="mermaid-block mermaid-block-loading" aria-label={t("i18n.renderingMermaid")} />
    );

  return (
    <PreviewFrame
      lang="mermaid"
      actions={
        <>
          {readySvg !== undefined && (
            <SvgDownloadButton
              onClick={() => {
                const svg = previewRef.current?.querySelector("svg");
                if (svg) downloadMermaidSvg(svg);
              }}
            />
          )}
          {previewButton}
        </>
      }
    >
      {body}
    </PreviewFrame>
  );
}

// What a previewed fence (mermaid here, svg in components/SvgBlock.tsx,
// plantuml in components/PlantUmlBlock.tsx) shares:
// the header with its toggle and download button, and the zoom viewer.

export function PreviewToggleButton({ isStreaming, previewVisible, onToggle, title, previewLabel }: {
  isStreaming?: boolean;
  previewVisible: boolean;
  onToggle: () => void;
  /** What a click shows: the source while the preview is visible, else the preview. */
  title: string;
  /** The label that turns the preview on, when "Preview" would not say enough. */
  previewLabel?: string;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      onClick={onToggle}
      disabled={isStreaming}
      title={isStreaming ? t("i18n.previewAfterStreaming") : title}
      className={["markdown-code-action", previewVisible ? "is-active" : ""].filter(Boolean).join(" ")}
    >
      {previewVisible ? t("i18n.source") : previewLabel ?? t("i18n.preview")}
    </button>
  );
}

export function SvgDownloadButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="markdown-code-action"
      title={`${t("i18n.downloadFile")} (SVG)`}
      aria-label={`${t("i18n.downloadFile")} (SVG)`}
      onClick={onClick}
    >
      SVG
    </button>
  );
}

export function PreviewFrame({ lang, actions, children }: { lang: string; actions: ReactNode; children: ReactNode }) {
  return (
    <div className="markdown-code-block" dir="ltr">
      <div className="markdown-code-header">
        <span className="markdown-code-lang">{lang}</span>
        <div className="markdown-code-actions">{actions}</div>
      </div>
      {children}
    </div>
  );
}

export function DiagramZoomDialog({ title, label, onClose, children }: {
  title: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [zoom, setZoom] = useState(1);
  useBackToClose(true, onClose);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();

    return () => {
      document.body.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="mermaid-zoom-dialog"
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="mermaid-zoom-layout motion-open-dialog">
        <div className="mermaid-zoom-toolbar">
          <span className="mermaid-zoom-title">{title}</span>
          <div className="mermaid-zoom-actions">
            <div className="mermaid-zoom-stepper">
              <button
                type="button"
                onClick={() => setZoom((value) => Math.max(ZOOM_MIN, value - ZOOM_STEP))}
                disabled={zoom <= ZOOM_MIN}
                title={t("i18n.zoomOut")}
                aria-label={t("i18n.zoomOut")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M5 12h14" />
                </svg>
              </button>
              <span className="mermaid-zoom-value">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((value) => Math.min(ZOOM_MAX, value + ZOOM_STEP))}
                disabled={zoom >= ZOOM_MAX}
                title={t("i18n.zoomIn")}
                aria-label={t("i18n.zoomIn")}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
            </div>
            <button
              type="button"
              className="mermaid-zoom-icon-button"
              onClick={() => setZoom(1)}
              title={t("i18n.fitToWidth")}
              aria-label={t("i18n.fitToWidth")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
              </svg>
            </button>
            <button
              type="button"
              className="mermaid-zoom-icon-button"
              onClick={onClose}
              title={t("i18n.close")}
              aria-label={t("i18n.close")}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        </div>
        <div
          className="mermaid-zoom-viewport"
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
        >
          <div className="mermaid-zoom-canvas" style={{ width: `${zoom * 100}%` }}>
            {children}
          </div>
        </div>
      </div>
    </dialog>
  );
}

interface CodeBlockProps {
  code: string;
  lang: string;
  headerAction?: ReactNode;
  isStreaming?: boolean;
}

// Prism's light theme uses backgroundColor, while its dark theme uses the
// background shorthand. Keep the pre background solely in customStyle so a
// theme switch cannot remove/update one and reset the other in React's diff.
const codeBlockDarkTheme = {
  ...vscDarkPlus,
  'pre[class*="language-"]': {
    ...vscDarkPlus['pre[class*="language-"]'],
  },
};
delete codeBlockDarkTheme['pre[class*="language-"]'].background;

type CodeLinesProps = Parameters<NonNullable<SyntaxHighlighterProps["renderer"]>>[0];

/**
 * A fence's lines, each a row of its number and its text (`.markdown-code-line`
 * in app/globals.css): long lines wrap, as in pi's TUI, and a wrapped line goes
 * on under its own text, never under the number. The text keeps the row's own
 * classes, which color the later lines of a token that spans several (a block
 * comment).
 */
function renderCodeLines({ rows, stylesheet, useInlineStyles }: CodeLinesProps) {
  return rows.map((row, index) => {
    const children = row.children ?? [];
    const number = children[0]?.properties?.className.includes("react-syntax-highlighter-line-number") ? children[0] : null;
    const text = {
      ...row,
      properties: { ...row.properties, className: [...(row.properties?.className ?? []), "markdown-code-line-text"] },
      children: number ? children.slice(1) : children,
    };
    return (
      // New when its tokens change in number, as the Source view's rows (FileViewer.tsx).
      <span key={`${index}-${text.children.length}`} className="markdown-code-line">
        {number && (
          <span
            className="markdown-code-line-number"
            data-line-number={index + 1}
            aria-hidden="true"
            style={number.properties?.style}
          />
        )}
        {renderSyntaxNode({ node: text, stylesheet, useInlineStyles, key: "text" })}
      </span>
    );
  });
}

/** Lines a folded block still shows, the last ones fading out. */
const FOLDED_LINES = 3;
/** Code of so few lines folds only past this length, where they wrap to more rows than that. */
const FOLD_MIN_CHARS = 400;
/** What a folded block tokenizes, enough to close most comments that open in its lines. */
const FOLDED_CHARS = 2_000;

/** Whether folding hides any of the code. */
function isFoldable(code: string): boolean {
  return code.length > FOLD_MIN_CHARS || code.split("\n", FOLDED_LINES + 1).length > FOLDED_LINES;
}

function renderFoldedCodeLines({ rows, ...props }: CodeLinesProps) {
  return renderCodeLines({ ...props, rows: rows.slice(0, FOLDED_LINES) });
}

/** The folded <pre>: its top padding and FOLDED_LINES rows, so a wrapped line is cut there too. */
const FOLDED_CODE_STYLE: CSSProperties = {
  maxHeight: `calc(11px + ${FOLDED_LINES} * 1.62em)`,
  overflow: "clip",
  maskImage: "linear-gradient(#000 35%, transparent)",
};

/** Lines per piece of a streaming fence. */
const STREAM_CHUNK_LINES = 64;

/** A finished piece of a streaming fence: same text, so React leaves it alone. */
const FrozenCodeChunk = memo(function FrozenCodeChunk({ text }: { text: string }) {
  return <span className="markdown-code-stream-chunk is-frozen">{text}</span>;
});

/**
 * A streaming fence's text in pieces of STREAM_CHUNK_LINES lines. Each chunk
 * only the last piece changes: React rewrites one short text node instead of
 * the whole fence, and the finished pieces, laid out on their own
 * (`content-visibility`, app/globals.css), are skipped while off screen.
 */
function StreamingCodeChunks({ code }: { code: string }) {
  const pieces: string[] = [];
  let start = 0;
  let lines = 0;
  for (let index = code.indexOf("\n"); index !== -1; index = code.indexOf("\n", index + 1)) {
    lines += 1;
    if (lines === STREAM_CHUNK_LINES) {
      // The newline between pieces is the block break itself: kept in the
      // text, a copied selection would get a blank line at every piece.
      pieces.push(code.slice(start, index));
      start = index + 1;
      lines = 0;
    }
  }
  const tail = code.slice(start);
  return (
    <>
      {pieces.map((text, index) => <FrozenCodeChunk key={index} text={text} />)}
      <span className="markdown-code-stream-chunk">{tail}</span>
    </>
  );
}

/**
 * Syntax-highlighted code block with copy button, folded to its first lines by its language.
 * Used as the "source" view for mermaid blocks and for all non-mermaid code fences.
 *
 * Memoized: parent markdown re-renders (e.g. streaming updates elsewhere in
 * the message list) must not re-run Prism tokenization on unchanged code.
 * While the owning message is still streaming, the block renders as plain
 * monospace text — highlighting a growing block re-tokenizes all of it on
 * every chunk, which is the single most expensive part of streamed rendering.
 * A finished block past this task's highlight budget (lib/highlight-queue.ts),
 * or mounted before its Prism language has loaded (lib/prism-languages.ts),
 * renders through the same highlighter as `text` (same lines, numbers and
 * box, no tokens) until an idle slice lets it take its language.
 */
export const CodeBlock = memo(function CodeBlock({ code, lang, headerAction, isStreaming }: CodeBlockProps) {
  const { isDark } = useTheme();
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  // Folding waits for the reply to end: its blocks mount anew then, and one folded
  // before would open again under the reader.
  const [open, setOpen] = useState(true);
  const foldable = !isStreaming && isFoldable(code);
  // An edited file's preview can leave a folded block with nothing to fold.
  const folded = foldable && !open;
  const { ref: headerRef, holdPlace } = useFoldInPlace<HTMLDivElement>(open);
  // The block's language loads as it mounts, streaming or not, so a streamed
  // reply usually finds it ready when it ends.
  const highlighted = useHighlightTurn(lang, code.length, !isStreaming);

  const copy = () => {
    // A refused copy is silent: no "Copied", and the rejection is handled
    // so it never surfaces as an unhandled one (lib/clipboard.ts).
    copyText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };

  return (
    <div className="markdown-code-block" dir="ltr">
      <div ref={headerRef} className="markdown-code-header">
        {!foldable ? <span className="markdown-code-lang">{lang || "text"}</span> : (
          <button
            type="button"
            className="markdown-code-lang markdown-code-fold"
            aria-expanded={open}
            title={t(open ? "i18n.collapse" : "i18n.expand")}
            onClick={() => {
              if (open) holdPlace();
              setOpen(!open);
            }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="4 2.5 7.5 6 4 9.5" />
            </svg>
            {lang || "text"}
          </button>
        )}
        <div className="markdown-code-actions">
          {headerAction}
          <button
            onClick={copy}
            className="markdown-code-action"
          >
            {copied ? t("i18n.copied") : t("i18n.copy")}
          </button>
        </div>
      </div>
      {isStreaming ? (
        <pre
          style={{
            margin: 0,
            padding: "11px 13px",
            fontSize: "calc(12.5px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.62,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            backgroundColor: "color-mix(in srgb, var(--bg) 92%, var(--bg-panel))",
          }}
        >
          <code style={{ fontFamily: "var(--font-mono)" }}><StreamingCodeChunks code={code} /></code>
        </pre>
      ) : (
        <SyntaxHighlighter
          language={highlighted ? lang || "text" : "text"}
          style={isDark ? codeBlockDarkTheme : vs}
          showLineNumbers
          lineNumberStyle={{
            color: "var(--text-dim)",
            fontStyle: "normal",
            flexShrink: 0,
            // The highlighter's own width for the whole code, so folding does not move the text.
            minWidth: `${String(code.split("\n").length).length}.25em`,
          }}
          renderer={folded ? renderFoldedCodeLines : renderCodeLines}
          customStyle={{
            margin: 0,
            padding: "11px 13px",
            fontSize: "calc(12.5px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.62,
            fontWeight: "var(--font-mono-weight)",
            // The light `vs` theme puts its own 1px #ddd border on <pre>; the
            // block's wrapper already draws the frame.
            border: "none",
            borderRadius: 0,
            backgroundColor: "color-mix(in srgb, var(--bg) 92%, var(--bg-panel))",
            ...(folded ? FOLDED_CODE_STYLE : null),
          }}
          codeTagProps={{ style: { fontFamily: "var(--font-mono)", fontWeight: "var(--font-mono-weight)" } }}
        >
          {folded ? code.slice(0, FOLDED_CHARS) : code}
        </SyntaxHighlighter>
      )}
    </div>
  );
});
