import type { Theme } from "@earendil-works/pi-coding-agent";
import type { KeybindingsManager } from "@earendil-works/pi-tui";
import { resolveTuiCursorMarkers, stripAnsi } from "./ansi";
import type { HeadlessCustomUiTui } from "./custom-ui-terminal";
import { ExtensionFrameSlot, MAX_EXTENSION_FRAME_COLUMNS } from "./extension-frame";

// `ctx.ui.setEditorComponent()`: an extension's own input editor. The page keeps its composer,
// so of that editor it shows one thing: the text drawn after the caret while the editor is
// empty, which is how extensions suggest the next message (pi has no call for it). The editor
// is drawn here, always empty, and gets no keys: the page shows the text in its own empty
// composer, and Tab there puts in what is shown, whatever key the extension takes it with.

type EditorFactory = (tui: HeadlessCustomUiTui, theme: unknown, keybindings: KeybindingsManager) => unknown;

/** Reverse video is the caret's cell: a space at the end of the text, or the suggestion's first letter. */
const CARET_RE = /\x1b\[7m([^\x1b]*)\x1b\[(?:0|27)?m/g;
/** The side borders of an editor drawn as a box. */
const SIDE_BORDERS_RE = /^\s*[│┃║▏▕]|[│┃║▏▕]\s*$/g;
/** The rule under the text, which may carry a label (`─── model ───`). */
const BOTTOM_BORDER_RE = /[─━═]{3}/;

/**
 * The text an empty editor's lines show after the caret, or `null`. It goes on over the rows down
 * to the editor's bottom rule; without a rule only the caret's row is known to be the editor's.
 */
export function suggestionAfterCaret(lines: readonly string[]): string | null {
  for (const [index, raw] of lines.entries()) {
    const line = resolveTuiCursorMarkers(raw);
    const caret = Array.from(line.matchAll(CARET_RE)).at(-1);
    if (!caret) continue;
    const below = lines.slice(index + 1).map((row) => stripAnsi(row));
    const rows = below.slice(0, Math.max(0, below.findIndex((row) => BOTTOM_BORDER_RE.test(row))));
    return [stripAnsi(caret[1] + line.slice(caret.index + caret[0].length)), ...rows]
      .map((row) => row.replace(SIDE_BORDERS_RE, "").trim())
      .join("\n")
      .trim() || null;
  }
  return null;
}

/** pi's `EditorTheme`, which its TUI hands an editor's factory. */
function editorTheme(theme: Theme) {
  const plain = (text: string) => text;
  return {
    borderColor: (text: string) => theme.fg("borderMuted", text),
    selectList: { selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain, noMatch: plain },
  };
}

export interface ExtensionEditorOptions {
  keybindings: KeybindingsManager;
  /** The suggestion to show changed; `null` for none. */
  onSuggestion(text: string | null): void;
  requestRender(): void;
}

export class ExtensionEditor {
  private currentFactory: unknown;
  /** What the editor draws, and whether the person dismissed it: until it draws another. */
  private drawn: string | null = null;
  private dismissed = false;
  private readonly slot: ExtensionFrameSlot;

  constructor(private readonly options: ExtensionEditorOptions) {
    this.slot = new ExtensionFrameSlot({
      onLines: (lines) => this.draw(lines && suggestionAfterCaret(lines)),
      // An editor the page cannot run is as before: without effect. The composer works on.
      onError: (error) => console.warn(
        `[pi-web] An extension's editor shows no suggestions: ${error instanceof Error ? error.message : String(error)}`,
      ),
      requestRender: () => options.requestRender(),
    });
    // Wide enough that a suggestion is not cut.
    this.slot.resize(MAX_EXTENSION_FRAME_COLUMNS);
  }

  get active(): boolean {
    return this.slot.active;
  }

  /** What `getEditorComponent()` answers: an extension wraps the editor set before it. */
  get factory(): unknown {
    return this.currentFactory;
  }

  getSuggestion(): string | null {
    return this.dismissed ? null : this.drawn;
  }

  set(factory: unknown): void {
    this.currentFactory = typeof factory === "function" ? factory : undefined;
    this.slot.set(typeof factory !== "function" ? undefined : (tui, theme) => {
      const editor = (factory as EditorFactory)(tui, editorTheme(theme), this.options.keybindings);
      if (editor && typeof editor === "object" && "focused" in editor) editor.focused = true;
      return editor;
    });
  }

  render(): void {
    this.slot.render();
  }

  /** Esc on `text` in a page; a newer suggestion than the page had stays. */
  dismiss(text: unknown): void {
    if (this.dismissed || this.drawn === null || text !== this.drawn) return;
    this.dismissed = true;
    this.options.onSuggestion(null);
  }

  dispose(): void {
    this.slot.dispose();
  }

  private draw(text: string | null): void {
    if (text === this.drawn) return;
    const shown = this.getSuggestion();
    this.drawn = text;
    this.dismissed = false;
    if (text !== shown) this.options.onSuggestion(text);
  }
}
