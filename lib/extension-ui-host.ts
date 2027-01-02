// Extension UI for one session, as pi's TUI shows it and pi-web renders it in the
// page: dialogs (select, confirm, input, editor) answered over the event stream,
// custom UIs rendered headless and the web cards that answer them (ADR 0008),
// widgets, statuses and notices. `AgentSessionWrapper` owns one, hands its
// `createExtensionUiContext()` to pi's extension runner, and routes the page's
// answers and input to it; the host reaches the session only through `options`.

import type { PiWebAgentEvent } from "./agent-events";
import type { CustomUiInput } from "./custom-ui-input";
import { Theme } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager as TuiKeybindingsManager, TUI_KEYBINDINGS } from "@earendil-works/pi-tui";
import { randomUUID } from "crypto";
import type { ExtensionUiContextLike, ToolInfo } from "./pi-types";
import type { BlockingExtensionUiRequest, ExtensionUiRequest, ExtensionUiResponse, ExtensionWidgetItem, NestedToolCall, WebCardOnRequest } from "./types";
import { extensionUiTheme } from "./extension-ui-theme";
import { ExtensionEditor } from "./extension-editor";
import { createGitBranchSource, ExtensionFrameSlot, gitBranchSourceReady, prepareGitBranchSource, type ExtensionFrameFactory, type GitBranchSource } from "./extension-frame";
import {
  createHeadlessCustomUiTui,
  DEFAULT_CUSTOM_UI_COLUMNS,
  DEFAULT_CUSTOM_UI_ROWS,
  MAX_CUSTOM_UI_COLUMNS,
  MAX_FULLSCREEN_CUSTOM_UI_COLUMNS,
  MAX_FULLSCREEN_CUSTOM_UI_ROWS,
  MIN_CUSTOM_UI_COLUMNS,
  MIN_FULLSCREEN_CUSTOM_UI_ROWS,
  type HeadlessCustomUiTui,
} from "./custom-ui-terminal";
import {
  rememberWebCards,
  resolveWebCardModule,
  resolveWebCards,
  WebPluginHost,
  type WebCard,
  type WebCardClaim,
  type WebCardModuleRef,
  type WebCardPlacement,
} from "./web-plugins";
import { WebCardChannels, type WebCardConnect } from "./web-card-channel";
import { WEB_CARD_MAX_MESSAGE_CHARS } from "./web-card-shell";
import { type McpCommandCandidate } from "./mcp-command";

type PendingUiResponse = {
  resolve: (response: ExtensionUiResponse) => void;
  cancel: () => void;
};

type CustomUiComponent = {
  render: (width: number) => string[];
  handleInput?: (data: string) => void;
  dispose?: () => void;
  invalidate?: () => void;
};

type ExtensionWidgetComponent = {
  render: (width: number) => unknown;
  dispose?: () => void;
};

type ExtensionWidgetFactory = (tui: HeadlessCustomUiTui, theme: Theme) => unknown;

type ActiveExtensionWidget = {
  key: string;
  component: ExtensionWidgetComponent;
  placement: "aboveEditor" | "belowEditor";
  generation: number;
  clearEmitted: boolean;
  rendered: boolean;
};

type ActiveCustomUi = {
  component: CustomUiComponent;
  /** The width the extension asked for, or the default. */
  width: number;
  /** The columns the page's panel holds, once it said: the component renders to the narrower. */
  pageColumns?: number;
  /** The rows the page's panel holds, once it said. Only a fullscreen custom UI is told them. */
  pageRows?: number;
  /** It asked for the whole terminal (`isFullscreenOverlay()`): the page gives it the whole chat area. */
  fullscreen: boolean;
  resolve: (value: unknown) => void;
  settled: boolean;
  /** Its card stays in a right-panel tab: the session is idle beside it, and Stop leaves it. */
  inPanel: boolean;
  /** pi's `custom(…, { blocked })`: the extension says it waits on the person, and for what. */
  blockedMessage?: string;
  /** No run waits for it (ExtensionUiRequest's `besideRun`). */
  besideRun: boolean;
};

/**
 * The message of pi's `custom()` option `blocked` (`{ kind, message }`), which pi's TUI reports
 * as program status while the component waits for input. Undefined when the extension passed
 * none: pi then never reports that UI as blocked on the person.
 */
function customUiBlockedMessage(options: unknown): string | undefined {
  if (!options || typeof options !== "object") return undefined;
  const blocked = (options as { blocked?: unknown }).blocked;
  if (!blocked || typeof blocked !== "object") return undefined;
  const message = (blocked as { message?: unknown }).message;
  return typeof message === "string" ? message : "";
}

/**
 * The web card answering a custom request (ADR 0008): a tool call's card, or the card a
 * command's `custom()` named, with what the extension handed over to feed it.
 */
type CustomUiClaim =
  | { toolCallId: string; nestedTool?: NestedToolCall }
  | {
    card: WebCardModuleRef;
    placement: WebCardPlacement;
    props?: () => unknown;
    onMessage?: (message: unknown) => void;
    onConnect?: WebCardConnect;
    /** The last props sent, as JSON: a render whose props failed keeps showing these. */
    propsJson?: string;
  };

const MAX_TIMER_MS = 2 ** 31 - 1;

type ExtensionUiRequestBody = Record<string, unknown> & {
  method: ExtensionUiRequest["method"];
  timeout?: number;
  expiresAt?: number;
};

const CUSTOM_UI_KEYBINDINGS = new TuiKeybindingsManager(TUI_KEYBINDINGS);

function firstLine(text: string): string {
  return text.split(/\r?\n/, 1)[0]?.trim() ?? "";
}

/** The `overlayOptions` of pi's `custom()`: an object, or a function that returns one. */
function overlayOptionsOf(options: unknown): { width?: unknown; maxHeight?: unknown; nonCapturing?: unknown } {
  const given = (options as { overlayOptions?: unknown } | null | undefined)?.overlayOptions;
  const resolved: unknown = typeof given === "function" ? given() : given;
  return resolved && typeof resolved === "object" ? resolved : {};
}

/**
 * Whether a `custom()` asks for the whole terminal: an overlay that takes the keys, `"100%"` wide and
 * `"100%"` tall at most. pi's TUI gives it the screen; the page gives it the whole chat area, where
 * the panel's "terminal" is that area: its columns and rows are what the area holds. Any other size
 * (a number, a smaller percentage) stays the usual panel, as before.
 */
function isFullscreenOverlay(options: unknown, overlay: { width?: unknown; maxHeight?: unknown; nonCapturing?: unknown }): boolean {
  return Boolean((options as { overlay?: unknown } | null | undefined)?.overlay)
    && overlay.nonCapturing !== true
    && overlay.width === "100%"
    && overlay.maxHeight === "100%";
}

/** An extension's dialog on a wrapper already disposed, which no page can answer. */
function closedSessionUiError(): Error {
  return new Error("The session has closed; no dialog can be shown");
}

/** What the host needs of its session. */
export interface ExtensionUiHostOptions {
  sessionId(): string;
  cwd(): string;
  /** Sends an event to the session's streams. */
  emit(event: PiWebAgentEvent): void;
  /** Whether any stream listens: a footer or header nobody sees is drawn only when read. */
  isWatched?(): boolean;
  /** False once the session is closed: a request then fails at once. */
  isAlive(): boolean;
  getAllTools(): ToolInfo[];
  /** The extensions the session loaded. */
  extensionPaths?(): string[];
  /** The tool a running call belongs to, for a tool card's claim. */
  toolNameOfCall(toolCallId: string): string | undefined;
  /** The running call another tool made under this id, for the same claim. */
  nestedToolCall(toolCallId: string): NestedToolCall | undefined;
  /** The extension command running in this session right now (`commandPromptScope`), if any. */
  commandScope(): { command: McpCommandCandidate; release: () => void } | undefined;
  /** What is being opened is a command's own: no run waits for it. */
  isCommandsOwnUi(): boolean;
  webPlugins?: WebPluginHost;
  /** Remember this session's cards for its folder (a normal session's, not a subagent's). */
  rememberWebCards: boolean;
  /** How many providers the session can pick a model from, as a footer's `footerData` reports it. */
  availableProviderCount?(): number;
}

/** A footer or header is drawn again this long after the session last moved, at most once. */
const EXTENSION_FRAME_RENDER_DELAY_MS = 100;

/** A session's last status items, with the extensions loaded when they were set. */
type RememberedStatuses = { extensionPaths: string[]; statuses: Map<string, string> };

const MAX_REMEMBERED_STATUS_SESSIONS = 500;

declare global {
  var __piWebExtensionStatusesBySession: Map<string, RememberedStatuses> | undefined;
}

/** Status items by session id, kept in this process for the session's next runtime (#2423). */
function rememberedStatuses(): Map<string, RememberedStatuses> {
  globalThis.__piWebExtensionStatusesBySession ??= new Map();
  return globalThis.__piWebExtensionStatusesBySession;
}

export class ExtensionUiHost {
  readonly pendingUiResponses = new Map<string, PendingUiResponse>();
  readonly pendingUiRequests = new Map<string, ExtensionUiRequest>();
  readonly activeCustomUis = new Map<string, ActiveCustomUi>();
  /** The custom request whose factory runs right now: a claim emitted from it is for that request. */
  private claimingCustomUiId: string | null = null;
  /** Custom requests a web card answers (ADR 0008), by request id. */
  private claimedCustomUis = new Map<string, CustomUiClaim>();
  /** The binary channels the pages' cards have open to their extensions. */
  private readonly cardChannels = new WebCardChannels((id, error) => this.options.emit({
    type: "extension_error",
    extensionPath: `custom-ui:${id}`,
    event: "web_card_channel",
    error: error instanceof Error ? error.message : String(error),
  }));
  private extensionUiAbortController = new AbortController();
  readonly extensionStatuses = new Map<string, string>();
  private extensionWidgets = new Map<string, ExtensionWidgetItem>();
  private activeExtensionWidgets = new Map<string, ActiveExtensionWidget>();
  private extensionWidgetGenerations = new Map<string, number>();
  private extensionWidgetsResetting = false;
  private readonly footerSlot = this.createFrameSlot("footer");
  private readonly headerSlot = this.createFrameSlot("header");
  /** An extension's own input editor, of which the page shows the suggested next message. */
  private readonly editor = new ExtensionEditor({
    keybindings: CUSTOM_UI_KEYBINDINGS,
    onSuggestion: (text) => this.options.emit({ type: "extension_editor_suggestion", text }),
    requestRender: () => this.scheduleExtensionFrameRender(),
  });
  private frameRenderTimer: ReturnType<typeof setTimeout> | null = null;
  /** The session moved while no stream listened: the footer and header are drawn when next read. */
  private framesStale = false;
  /** The branch a footer reads; started with the first footer, gone with the session. */
  private gitBranchSource: GitBranchSource | null = null;
  private gitBranchSourceStarted = false;
  private framesDisposed = false;
  private framesResetting = false;
  private readonly branchChangeCallbacks = new Set<() => void>();

  constructor(private readonly options: ExtensionUiHostOptions) {
    options.webPlugins?.onClaim((claim) => this.claimCustomUiForWebCard(claim));
    this.restoreExtensionStatuses();
  }

  /**
   * An item does not say whose it is, and only its extension clears it. So items come back only
   * while every extension loaded then still is: not after one was removed, nor in Chat only.
   */
  private restoreExtensionStatuses(): void {
    const remembered = rememberedStatuses().get(this.options.sessionId());
    if (!remembered) return;
    const loaded = new Set(this.options.extensionPaths?.());
    if (!remembered.extensionPaths.every((path) => loaded.has(path))) return;
    for (const [key, text] of remembered.statuses) this.extensionStatuses.set(key, text);
  }

  private rememberExtensionStatuses(): void {
    // A timer of a closed runtime must not overwrite what the next one shows.
    if (!this.options.isAlive()) return;
    const remembered = rememberedStatuses();
    const sessionId = this.options.sessionId();
    remembered.delete(sessionId);
    if (this.extensionStatuses.size === 0) return;
    remembered.set(sessionId, {
      extensionPaths: this.options.extensionPaths?.() ?? [],
      statuses: new Map(this.extensionStatuses),
    });
    if (remembered.size > MAX_REMEMBERED_STATUS_SESSIONS) remembered.delete(remembered.keys().next().value as string);
  }

  /** A reload starts without items: each extension sets its own again. */
  resetExtensionStatusesForReload(): void {
    this.extensionStatuses.clear();
    this.rememberExtensionStatuses();
  }

  /** Every open extension dialog and custom overlay gets the answer a closed one gets. */
  cancelExtensionUi(): void {
    for (const pending of Array.from(this.pendingUiResponses.values())) pending.cancel();
    for (const id of Array.from(this.activeCustomUis.keys())) this.closeCustomUi(id, undefined);
  }

  /**
   * What an open request waits on the person for, as pi's program status reports it
   * (`ProgramStatusReporter`): a dialog's title, a custom UI's `blocked.message`, each cut to its
   * first line. Undefined when pi would not report it blocked: a custom UI the extension did not
   * mark `blocked`, or one already closed.
   */
  blockedMessage(request: BlockingExtensionUiRequest): string | undefined {
    if (request.method !== "custom") return firstLine(request.title);
    const message = this.activeCustomUis.get(request.id)?.blockedMessage;
    return message === undefined ? undefined : firstLine(message);
  }

  resolveExtensionUiResponse(response: ExtensionUiResponse): void {
    const pending = this.pendingUiResponses.get(response.id);
    if (!pending) return;
    pending.resolve(response);
  }

  getExtensionStatuses(): Array<{ key: string; text: string }> {
    return Array.from(this.extensionStatuses, ([key, text]) => ({ key, text }));
  }

  getExtensionWidgets(): ExtensionWidgetItem[] {
    return Array.from(this.extensionWidgets.values());
  }

  getExtensionFooter(): string[] | null {
    this.renderStaleExtensionFrames();
    return this.footerSlot.getLines();
  }

  getExtensionHeader(): string[] | null {
    this.renderStaleExtensionFrames();
    return this.headerSlot.getLines();
  }

  getEditorSuggestion(): string | null {
    this.renderStaleExtensionFrames();
    return this.editor.getSuggestion();
  }

  dismissEditorSuggestion(text: unknown): void {
    this.editor.dismiss(text);
  }

  private createFrameSlot(frame: "footer" | "header"): ExtensionFrameSlot {
    const method = frame === "footer" ? "setFooter" : "setHeader";
    return new ExtensionFrameSlot({
      onLines: (lines) => this.options.emit({ type: frame === "footer" ? "extension_footer" : "extension_header", lines }),
      onError: (error) => this.options.emit({
        type: "extension_error",
        extensionPath: `extension-ui:${method}`,
        event: method,
        error: error instanceof Error ? error.message : String(error),
      }),
      requestRender: () => this.scheduleExtensionFrameRender(),
    });
  }

  private setExtensionFrame(slot: ExtensionFrameSlot, factory: unknown, build: (factory: (...args: unknown[]) => unknown) => ExtensionFrameFactory): void {
    // A component torn down by a reload must not set another as it goes, as with widgets.
    if (!this.options.isAlive() || this.framesDisposed || this.framesResetting) return;
    slot.set(typeof factory === "function" ? build(factory as (...args: unknown[]) => unknown) : undefined);
  }

  /**
   * What pi's TUI hands a footer besides `tui` and `theme`. The statuses are the live map: a
   * custom footer is where they show, since it replaces the footer that printed them.
   */
  private footerData() {
    this.startGitBranchSource();
    return {
      getGitBranch: (): string | null => this.gitBranchSource?.getGitBranch() ?? null,
      getExtensionStatuses: (): ReadonlyMap<string, string> => this.extensionStatuses,
      getAvailableProviderCount: (): number => this.options.availableProviderCount?.() ?? 0,
      onBranchChange: (callback: () => void): (() => void) => {
        this.branchChangeCallbacks.add(callback);
        return () => { this.branchChangeCallbacks.delete(callback); };
      },
    };
  }

  /** Started with the first footer, before its factory runs, so the branch reads at once. */
  private startGitBranchSource(): void {
    if (this.gitBranchSourceStarted) return;
    this.gitBranchSourceStarted = true;
    const attach = () => {
      const source = this.framesDisposed ? null : createGitBranchSource(this.options.cwd());
      if (!source) return false;
      this.gitBranchSource = source;
      source.onBranchChange(() => this.gitBranchChanged());
      return true;
    };
    if (gitBranchSourceReady()) {
      attach();
      return;
    }
    // Only a wrapper made outside `startRpcSession()` gets here: its first footer is drawn
    // without a branch, and hears of it like a change once the SDK's class is read.
    void prepareGitBranchSource().then(() => {
      if (attach()) this.gitBranchChanged();
    });
  }

  private gitBranchChanged(): void {
    for (const callback of Array.from(this.branchChangeCallbacks)) {
      try {
        callback();
      } catch {
        // One footer's listener must not keep the others from hearing of the branch.
      }
    }
    this.scheduleExtensionFrameRender();
  }

  /**
   * The footer, header, status items and widgets as a page that just opened its stream must show
   * them. All, always, `null` or empty for none: the page may hold one this wrapper never had,
   * from the wrapper this one replaced (another page switched the session to Chat only), or one
   * removed while it was away. And opening the stream is what starts a closed session's runtime,
   * so the state the page read first knew of none.
   */
  extensionDisplayEvents(): [
    Extract<PiWebAgentEvent, { type: "extension_footer" }>,
    Extract<PiWebAgentEvent, { type: "extension_header" }>,
    Extract<PiWebAgentEvent, { type: "extension_displays" }>,
  ] {
    this.renderStaleExtensionFrames();
    return [
      { type: "extension_footer", lines: this.footerSlot.getLines() },
      { type: "extension_header", lines: this.headerSlot.getLines() },
      { type: "extension_displays", extensionStatuses: this.getExtensionStatuses(), extensionWidgets: this.getExtensionWidgets(), editorSuggestion: this.editor.getSuggestion() },
    ];
  }

  /**
   * Draws now what a session nobody watched skipped. Called before a stream subscribes, so the
   * lines it reports reach no one twice, and before any read of them.
   */
  renderStaleExtensionFrames(): void {
    if (!this.framesStale) return;
    this.framesStale = false;
    if (!this.options.isAlive() || this.framesDisposed) return;
    this.footerSlot.render();
    this.headerSlot.render();
    this.editor.render();
  }

  /**
   * pi's TUI draws its whole screen, a custom footer and header included, whenever anything
   * changes; they read the session as they draw (tokens, the model, statuses). Here they are
   * drawn again shortly after each session event, and the page hears only of changed lines.
   */
  scheduleExtensionFrameRender(): void {
    if (this.frameRenderTimer || this.framesDisposed) return;
    if (!this.footerSlot.active && !this.headerSlot.active && !this.editor.active) return;
    // A footer may walk the whole branch as it draws (pi's custom-footer example sums its usage),
    // ten times a second in a run: a background run or subagent nobody watches skips it.
    if (this.options.isWatched?.() === false) {
      this.framesStale = true;
      return;
    }
    this.frameRenderTimer = setTimeout(() => {
      this.frameRenderTimer = null;
      if (!this.options.isAlive() || this.framesDisposed) return;
      if (this.options.isWatched?.() === false) {
        this.framesStale = true;
        return;
      }
      this.framesStale = false;
      this.footerSlot.render();
      this.headerSlot.render();
      this.editor.render();
    }, EXTENSION_FRAME_RENDER_DELAY_MS);
  }

  /**
   * The page's footer holds `columns` terminal cells: the footer renders again to fit, as pi's
   * does when its terminal is resized. The header keeps 92.
   */
  resizeExtensionFooter(columns: unknown): void {
    if (typeof columns !== "number" || this.framesDisposed) return;
    this.footerSlot.resize(columns);
  }

  /** A reload: the extensions start over and set their footer and header again, as in pi's TUI. */
  resetExtensionFrames(): void {
    this.framesResetting = true;
    try {
      this.footerSlot.set(undefined);
      this.headerSlot.set(undefined);
      this.editor.set(undefined);
      this.branchChangeCallbacks.clear();
    } finally {
      this.framesResetting = false;
    }
  }

  /** The session is closing: nothing is drawn again and no page is told. */
  disposeExtensionFrames(): void {
    this.framesDisposed = true;
    if (this.frameRenderTimer) clearTimeout(this.frameRenderTimer);
    this.frameRenderTimer = null;
    this.footerSlot.dispose();
    this.headerSlot.dispose();
    this.editor.dispose();
    this.branchChangeCallbacks.clear();
    this.gitBranchSource?.dispose();
    this.gitBranchSource = null;
  }

  private nextExtensionWidgetGeneration(key: string): number {
    const generation = (this.extensionWidgetGenerations.get(key) ?? 0) + 1;
    this.extensionWidgetGenerations.set(key, generation);
    return generation;
  }

  private disposeExtensionWidgetComponent(component: unknown): void {
    if (!component || (typeof component !== "object" && typeof component !== "function")) return;
    const dispose = (component as { dispose?: unknown }).dispose;
    if (typeof dispose !== "function") return;
    try {
      dispose.call(component);
    } catch {
      // Ignore dispose errors from extension widgets.
    }
  }

  private emitExtensionWidgetClear(key: string): void {
    this.options.emit({
      type: "extension_ui_request",
      id: randomUUID(),
      method: "setWidget",
      widgetKey: key,
      widgetLines: undefined,
      widgetPlacement: undefined,
    });
  }

  private clearExtensionWidget(key: string, emitClear = true): number {
    const generation = this.nextExtensionWidgetGeneration(key);

    const active = this.activeExtensionWidgets.get(key);
    this.activeExtensionWidgets.delete(key);
    this.extensionWidgets.delete(key);
    if (active) this.disposeExtensionWidgetComponent(active.component);
    if (this.extensionWidgetGenerations.get(key) !== generation) return generation;
    if (emitClear) this.emitExtensionWidgetClear(key);
    return generation;
  }

  clearExtensionWidgets(emitClear: boolean): void {
    const keys = new Set([
      ...this.extensionWidgets.keys(),
      ...this.activeExtensionWidgets.keys(),
    ]);
    for (const key of keys) this.clearExtensionWidget(key, emitClear);
  }

  resetExtensionWidgetsForReload(): void {
    this.extensionWidgetsResetting = true;
    try {
      const factoryKeys = [...this.activeExtensionWidgets.keys()];
      for (const key of factoryKeys) this.clearExtensionWidget(key);
      // Keep the existing array-widget reload behavior: snapshots are reset and
      // the next extension session_start repopulates them.
      this.extensionWidgets.clear();
    } finally {
      this.extensionWidgetsResetting = false;
    }
  }

  private emitExtensionWidgetError(key: string, error: unknown): void {
    this.options.emit({
      type: "extension_error",
      extensionPath: `extension-widget:${key}`,
      event: "setWidget",
      error: error instanceof Error ? error.message : String(error),
    });
  }

  private failExtensionWidget(
    key: string,
    generation: number,
    error: unknown,
    clearEmitted: boolean,
    component?: unknown,
  ): void {
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.disposeExtensionWidgetComponent(component);
      return;
    }

    const active = this.activeExtensionWidgets.get(key);
    let shouldEmitClear = !clearEmitted;
    if (active?.generation === generation) {
      shouldEmitClear = active.rendered || !active.clearEmitted;
      this.activeExtensionWidgets.delete(key);
      this.disposeExtensionWidgetComponent(active.component);
    } else {
      this.disposeExtensionWidgetComponent(component);
    }
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.emitExtensionWidgetError(key, error);
      return;
    }
    this.extensionWidgets.delete(key);
    if (shouldEmitClear) this.emitExtensionWidgetClear(key);
    this.emitExtensionWidgetError(key, error);
  }

  private renderExtensionWidget(active: ActiveExtensionWidget): void {
    if (
      this.activeExtensionWidgets.get(active.key) !== active
      || this.extensionWidgetGenerations.get(active.key) !== active.generation
    ) return;

    let lines: unknown;
    try {
      lines = active.component.render(DEFAULT_CUSTOM_UI_COLUMNS);
    } catch (error) {
      this.failExtensionWidget(active.key, active.generation, error, active.clearEmitted);
      return;
    }
    if (!Array.isArray(lines) || !lines.every((line) => typeof line === "string")) {
      this.failExtensionWidget(
        active.key,
        active.generation,
        new Error("Extension widget render must return string[]"),
        active.clearEmitted,
      );
      return;
    }
    if (
      this.activeExtensionWidgets.get(active.key) !== active
      || this.extensionWidgetGenerations.get(active.key) !== active.generation
    ) return;

    const widgetLines = lines as string[];
    this.extensionWidgets.set(active.key, {
      key: active.key,
      lines: widgetLines,
      placement: active.placement,
    });
    active.rendered = true;
    this.options.emit({
      type: "extension_ui_request",
      id: randomUUID(),
      method: "setWidget",
      widgetKey: active.key,
      widgetLines,
      widgetPlacement: active.placement,
    });
  }

  private setExtensionWidgetFactory(
    key: string,
    factory: ExtensionWidgetFactory,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void {
    const hadPrevious = this.extensionWidgets.has(key) || this.activeExtensionWidgets.has(key);
    const generation = this.clearExtensionWidget(key, hadPrevious);
    if (this.extensionWidgetGenerations.get(key) !== generation) return;
    const tui = createHeadlessCustomUiTui(() => {
      const active = this.activeExtensionWidgets.get(key);
      if (active?.generation === generation) this.renderExtensionWidget(active);
    }, DEFAULT_CUSTOM_UI_COLUMNS);

    let component: unknown;
    try {
      component = factory(tui, extensionUiTheme());
    } catch (error) {
      this.failExtensionWidget(key, generation, error, hadPrevious);
      return;
    }
    if (this.extensionWidgetGenerations.get(key) !== generation) {
      this.disposeExtensionWidgetComponent(component);
      return;
    }
    if (
      !component
      || (typeof component !== "object" && typeof component !== "function")
      || typeof (component as { render?: unknown }).render !== "function"
    ) {
      this.failExtensionWidget(
        key,
        generation,
        new Error("Extension widget factory must return a component with render(width)"),
        hadPrevious,
        component,
      );
      return;
    }

    const active: ActiveExtensionWidget = {
      key,
      component: component as ExtensionWidgetComponent,
      placement: options?.placement ?? "aboveEditor",
      generation,
      clearEmitted: hadPrevious,
      rendered: false,
    };
    this.activeExtensionWidgets.set(key, active);
    this.renderExtensionWidget(active);
  }

  private getCustomUiWidth(width: unknown): number {
    return typeof width === "number" && Number.isFinite(width)
      ? Math.max(40, Math.min(MAX_CUSTOM_UI_COLUMNS, Math.round(width)))
      : DEFAULT_CUSTOM_UI_COLUMNS;
  }

  /**
   * As pi's TUI clamps an overlay to its terminal: the asked width, at most what the page holds. A
   * fullscreen one asked for all of it.
   */
  private customUiRenderWidth(custom: ActiveCustomUi): number {
    if (custom.fullscreen) return custom.pageColumns ?? custom.width;
    return custom.pageColumns === undefined ? custom.width : Math.min(custom.width, custom.pageColumns);
  }

  /** The rows the component is told it has: the page's panel holds them for a fullscreen one, else the default. */
  private customUiRows(custom: ActiveCustomUi): number {
    return custom.fullscreen ? custom.pageRows ?? DEFAULT_CUSTOM_UI_ROWS : DEFAULT_CUSTOM_UI_ROWS;
  }

  /**
   * The page's panel holds `columns` terminal cells, and `rows` of them when it is a fullscreen one
   * (the rows of a panel that grows with its lines are no size): an open custom UI renders again to
   * fit, as pi's TUI renders again when its terminal is resized.
   */
  resizeCustomUi(id: unknown, columns: unknown, rows?: unknown): void {
    if (typeof id !== "string" || typeof columns !== "number" || !Number.isFinite(columns)) return;
    const custom = this.activeCustomUis.get(id);
    if (!custom || custom.settled) return;
    const maxColumns = custom.fullscreen ? MAX_FULLSCREEN_CUSTOM_UI_COLUMNS : MAX_CUSTOM_UI_COLUMNS;
    const pageColumns = Math.max(MIN_CUSTOM_UI_COLUMNS, Math.min(maxColumns, Math.floor(columns)));
    const pageRows = custom.fullscreen && typeof rows === "number" && Number.isFinite(rows)
      ? Math.max(MIN_FULLSCREEN_CUSTOM_UI_ROWS, Math.min(MAX_FULLSCREEN_CUSTOM_UI_ROWS, Math.floor(rows)))
      : custom.pageRows;
    if (custom.pageColumns === pageColumns && custom.pageRows === pageRows) return;
    const before = [this.customUiRenderWidth(custom), this.customUiRows(custom)];
    custom.pageColumns = pageColumns;
    custom.pageRows = pageRows;
    if (this.customUiRenderWidth(custom) !== before[0] || this.customUiRows(custom) !== before[1]) {
      this.emitCustomUiRender(id, custom);
    }
  }

  private emitCustomUiRender(id: string, custom: ActiveCustomUi): void {
    let lines: string[];
    try {
      lines = custom.component.render(this.customUiRenderWidth(custom));
    } catch (error) {
      lines = [`Extension custom UI render failed: ${error instanceof Error ? error.message : String(error)}`];
    }
    // A claimed request still renders: its lines are the page's fallback when the card fails.
    const claim = this.claimedCustomUis.get(id);
    const event: ExtensionUiRequest = {
      type: "extension_ui_request",
      id,
      method: "custom",
      lines,
      ...(custom.besideRun ? { besideRun: true } : {}),
      ...(custom.fullscreen ? { fullscreen: true } : {}),
      ...(claim ? { webCard: this.webCardForRequest(id, claim) } : {}),
    };
    this.pendingUiRequests.set(id, event);
    this.options.emit(event);
  }

  /**
   * The cards this session has (ADR 0008): its extensions' registrations for the tools pi
   * registered, each read from that tool's own folder.
   */
  getWebCards(): Map<string, WebCard> {
    if (!this.options.webPlugins) return new Map();
    return resolveWebCards(this.options.webPlugins.getRegistrations(), this.options.getAllTools());
  }

  rememberCwdWebCards(): void {
    if (!this.options.rememberWebCards || !this.options.isAlive()) return;
    try {
      rememberWebCards(this.options.cwd(), this.getWebCards());
    } catch (error) {
      console.warn(`[pi-web] session ${this.options.sessionId()}: could not list web cards:`, error instanceof Error ? error.message : error);
    }
  }

  /**
   * What the page learns of a request's card: the tool call it belongs to, or a command
   * card's placement and the JSON its `props()` returns now. Props that fail to read, or
   * that are not JSON within 64 KiB, leave the card with the last ones it had.
   */
  private webCardForRequest(id: string, claim: CustomUiClaim): WebCardOnRequest {
    if ("toolCallId" in claim) return claim;
    if (claim.props) {
      try {
        const json = JSON.stringify(claim.props());
        if (json !== undefined && json.length <= WEB_CARD_MAX_MESSAGE_CHARS) claim.propsJson = json;
      } catch (error) {
        this.options.emit({
          type: "extension_error",
          extensionPath: `custom-ui:${id}`,
          event: "web_card_props",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return {
      placement: claim.placement,
      ...(claim.propsJson !== undefined ? { props: JSON.parse(claim.propsJson) as unknown } : {}),
    };
  }

  /**
   * `pi-web/v1/claim-ui` from inside a custom factory: the request being opened is answered
   * by a card. pi's bus delivers synchronously, so the factory pi-web is calling right now is
   * the one that sent it. A tool call's claim is honoured if that call's tool has a card here;
   * a command's names its module, read from that command's extension folder, so it is honoured
   * only inside a command handler of this session.
   */
  private claimCustomUiForWebCard(claim: WebCardClaim): void {
    const id = this.claimingCustomUiId;
    if (!id) return;
    if ("toolCallId" in claim) {
      const nestedTool = this.options.nestedToolCall(claim.toolCallId);
      const toolName = nestedTool?.name ?? this.options.toolNameOfCall(claim.toolCallId);
      if (toolName === undefined || !this.getWebCards().has(toolName)) return;
      this.claimedCustomUis.set(id, { toolCallId: claim.toolCallId, ...(nestedTool ? { nestedTool } : {}) });
      return;
    }
    const scope = this.options.commandScope();
    if (!scope) return;
    const card = resolveWebCardModule(scope.command.sourceInfo, claim.entry);
    if (!card) return;
    this.claimedCustomUis.set(id, {
      card,
      placement: claim.placement,
      ...(claim.props ? { props: claim.props } : {}),
      ...(claim.onMessage ? { onMessage: claim.onMessage } : {}),
      ...(claim.onConnect ? { onConnect: claim.onConnect } : {}),
    });
  }

  /** The module of the card a command's open custom request named, for the page to load. */
  getCustomUiCardModule(id: string): WebCardModuleRef | null {
    const claim = this.claimedCustomUis.get(id);
    return claim && "card" in claim && this.activeCustomUis.has(id) ? claim.card : null;
  }

  /**
   * Opens a page's binary channel to the extension whose card asks for one: the bytes that go
   * down, or null when the request is over or its extension takes none.
   */
  connectCardChannel(id: string, channelId: string, signal: AbortSignal): ReadableStream<Uint8Array> | null {
    const claim = this.claimedCustomUis.get(id);
    if (!claim || !("card" in claim) || !claim.onConnect || !this.activeCustomUis.has(id)) return null;
    return this.cardChannels.connect(id, channelId, claim.onConnect, signal);
  }

  /** One POST of a page's channel (`WebCardChannels.receive`). */
  takeCardChannelInput(id: string, channelId: string, seq: number, body: Uint8Array): Promise<"taken" | "lost" | "gone"> {
    return this.cardChannels.receive(id, channelId, seq, body);
  }

  /** What the page hands a custom UI, one at a time and in its order (`lib/custom-ui-input.ts`). */
  takeCustomUiInput(input: CustomUiInput): void {
    switch (input.type) {
      case "extension_ui_input": return this.handleExtensionUiInput(input.id, input.data);
      case "custom_ui_message": return this.sendWebCardMessage(input.id, input.message);
      case "custom_ui_result": return this.settleClaimedCustomUi(input.id, input.value);
    }
  }

  /**
   * A command card's `send(message)`: the extension's `onMessage` gets it, as its component's
   * `handleInput` gets a key, and the card is drawn again from its props.
   */
  private sendWebCardMessage(id: unknown, message: unknown): void {
    if (typeof id !== "string") return;
    const claim = this.claimedCustomUis.get(id);
    const custom = this.activeCustomUis.get(id);
    if (!claim || !("card" in claim) || !claim.onMessage || !custom) return;
    let json: string | undefined;
    try {
      json = JSON.stringify(message);
    } catch {
      return;
    }
    if (json === undefined || json.length > WEB_CARD_MAX_MESSAGE_CHARS) return;
    const emitError = (error: unknown) => {
      this.options.emit({
        type: "extension_error",
        extensionPath: `custom-ui:${id}`,
        event: "web_card_message",
        error: error instanceof Error ? error.message : String(error),
      });
    };
    try {
      const result = claim.onMessage(JSON.parse(json) as unknown) as unknown;
      if (result && typeof (result as PromiseLike<unknown>).then === "function") {
        void Promise.resolve(result).catch(emitError);
      }
    } catch (error) {
      emitError(error);
    }
    if (this.activeCustomUis.get(id) === custom) this.emitCustomUiRender(id, custom);
  }

  /** A card's `done(value)`: only a claimed request that is still open takes it. */
  private settleClaimedCustomUi(id: unknown, value: unknown): void {
    if (typeof id !== "string" || !this.claimedCustomUis.has(id) || !this.activeCustomUis.has(id)) return;
    this.closeCustomUi(id, value);
  }

  closeCustomUi(id: string, value: unknown): void {
    const custom = this.activeCustomUis.get(id);
    if (!custom || custom.settled) return;
    custom.settled = true;
    this.activeCustomUis.delete(id);
    this.pendingUiRequests.delete(id);
    this.claimedCustomUis.delete(id);
    this.cardChannels.closeRequest(id);
    try {
      custom.component.dispose?.();
    } catch {
      // Ignore dispose errors from extension UI components.
    }
    this.options.emit({
      type: "extension_ui_request",
      id,
      method: "custom",
      lines: [],
      closed: true,
    });
    custom.resolve(value);
  }

  private handleExtensionUiInput(id: string, data: string): void {
    const custom = this.activeCustomUis.get(id);
    if (!custom || typeof data !== "string") return;
    try {
      custom.component.handleInput?.(data);
      if (this.activeCustomUis.has(id)) this.emitCustomUiRender(id, custom);
    } catch (error) {
      this.closeCustomUi(id, undefined);
      this.options.emit({
        type: "extension_error",
        extensionPath: `custom-ui:${id}`,
        event: "custom_ui_input",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private requestExtensionCustomUi<T>(
    factory: unknown,
    options?: unknown,
  ): Promise<T> {
    if (typeof factory !== "function") return Promise.resolve(undefined as T);
    if (!this.options.isAlive()) return Promise.reject(closedSessionUiError());

    const stopSignal = this.extensionUiAbortController.signal;
    if (stopSignal.aborted) return Promise.reject(stopSignal.reason);

    const id = randomUUID();
    const overlay = overlayOptionsOf(options);
    const width = this.getCustomUiWidth(overlay.width);
    const fullscreen = isFullscreenOverlay(options, overlay);
    // pi's TUI leaves the keys to the editor beside a `nonCapturing` overlay.
    const besideRun = this.options.isCommandsOwnUi()
      || (Boolean((options as { overlay?: unknown } | null | undefined)?.overlay) && overlay.nonCapturing === true);
    const scope = this.options.commandScope();

    return new Promise<T>((resolve, reject) => {
      let completed = false;
      let mounted = false;
      let outlivesStop = false;
      const tui = createHeadlessCustomUiTui(
        () => {
          const custom = this.activeCustomUis.get(id);
          if (custom) this.emitCustomUiRender(id, custom);
        },
        () => {
          const custom = this.activeCustomUis.get(id);
          return custom ? this.customUiRenderWidth(custom) : width;
        },
        () => {
          const custom = this.activeCustomUis.get(id);
          return custom ? this.customUiRows(custom) : DEFAULT_CUSTOM_UI_ROWS;
        },
      );
      const finish = (value: T) => {
        if (completed) return;
        completed = true;
        this.claimedCustomUis.delete(id);
        stopSignal.removeEventListener("abort", onStop);
        if (stopSignal.aborted && !outlivesStop) reject(stopSignal.reason);
        else resolve(value);
      };
      const done = (value: T) => {
        // Once mounted, cleanup can call done() again after the UI has left the map.
        if (mounted) {
          this.closeCustomUi(id, value);
        } else {
          finish(value);
        }
      };
      const onStop = () => done(undefined as T);
      stopSignal.addEventListener("abort", onStop, { once: true });

      Promise.resolve()
        .then(() => {
          if (completed) return undefined;
          // A web card's claim is emitted from the factory's synchronous part (ADR 0008).
          this.claimingCustomUiId = id;
          try {
            return factory(tui, extensionUiTheme(), CUSTOM_UI_KEYBINDINGS, done);
          } finally {
            this.claimingCustomUiId = null;
          }
        })
        .then((component) => {
          if (completed) {
            try {
              (component as CustomUiComponent | undefined)?.dispose?.();
            } catch {
              // Ignore dispose errors from a component completed before mounting.
            }
            return;
          }
          if (!component || typeof component !== "object" || typeof (component as CustomUiComponent).render !== "function") {
            finish(undefined as T);
            return;
          }
          // A command's card placed in the panel stays open beside the chat: the command's
          // prompt is handed back (CommandPromptScope), and Stop, which stops a run, leaves it.
          const claim = this.claimedCustomUis.get(id);
          const inPanel = claim !== undefined && "card" in claim && claim.placement === "panel";
          const custom: ActiveCustomUi = {
            component: component as CustomUiComponent,
            width,
            resolve: (value) => finish(value as T),
            settled: false,
            inPanel,
            blockedMessage: customUiBlockedMessage(options),
            besideRun,
            fullscreen,
          };
          this.activeCustomUis.set(id, custom);
          mounted = true;
          if (inPanel) {
            outlivesStop = true;
            stopSignal.removeEventListener("abort", onStop);
          }
          this.emitCustomUiRender(id, custom);
          if (inPanel && scope) scope.release();
        })
        .catch((error) => {
          if (completed) return;
          this.options.emit({
            type: "extension_error",
            extensionPath: `custom-ui:${id}`,
            event: "custom_ui",
            error: error instanceof Error ? error.message : String(error),
          });
          finish(undefined as T);
        });
    });
  }

  private requestExtensionUi<T>(
    request: ExtensionUiRequestBody,
    defaultValue: T,
    parseResponse: (response: ExtensionUiResponse) => T,
    rawTimeout?: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) return Promise.resolve(defaultValue);
    // As pi's TUI (`opts.timeout > 0`, counted down in seconds): only a positive number is a
    // deadline, and a huge one (Infinity, Number.MAX_SAFE_INTEGER) waits for the person.
    const timeout = typeof rawTimeout === "number" && rawTimeout > 0 && Number.isFinite(rawTimeout) ? rawTimeout : undefined;
    // Past destroy() nobody can answer: a session_start the shutdown deadline cut short goes on,
    // and is refused at once, as after Stop. A cancelled answer would let a handler that asks
    // until it is answered spin the server forever.
    if (!this.options.isAlive()) return Promise.reject(closedSessionUiError());
    const stopSignal = this.extensionUiAbortController.signal;
    if (stopSignal.aborted) return Promise.reject(stopSignal.reason);
    const abortSignal = signal ? AbortSignal.any([signal, stopSignal]) : stopSignal;

    const id = randomUUID();
    const deadline = Date.now() + (timeout ?? 0);
    // Each caller builds the body of its own method.
    const fullRequest = {
      type: "extension_ui_request",
      id,
      ...request,
      ...(timeout ? { timeout, expiresAt: deadline } : {}),
    } as ExtensionUiRequest;

    return new Promise((resolve, reject) => {
      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timeoutId) clearTimeout(timeoutId);
        abortSignal.removeEventListener("abort", onAbort);
        this.pendingUiRequests.delete(id);
        this.pendingUiResponses.delete(id);
        this.options.emit({ type: "extension_ui_closed", id });
      };
      const settle = (value: T) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (stopSignal.aborted) reject(stopSignal.reason);
        else resolve(value);
      };
      const onAbort = () => settle(defaultValue);

      // setTimeout fires after 1 ms past 2^31 - 1 ms, so a long deadline is waited in steps.
      const armTimeout = () => {
        const left = deadline - Date.now();
        timeoutId = left <= MAX_TIMER_MS
          ? setTimeout(() => settle(defaultValue), Math.max(0, left))
          : setTimeout(armTimeout, MAX_TIMER_MS);
      };
      if (timeout) armTimeout();
      abortSignal.addEventListener("abort", onAbort, { once: true });

      this.pendingUiRequests.set(id, fullRequest);
      this.pendingUiResponses.set(id, {
        resolve: (response) => settle(parseResponse(response)),
        cancel: () => settle(defaultValue),
      });
      this.options.emit(fullRequest);
    });
  }

  createExtensionUiContext(): ExtensionUiContextLike {
    return {
      select: (title, options, opts) => this.requestExtensionUi(
        { method: "select", title, options },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      confirm: (title, message, opts) => this.requestExtensionUi(
        { method: "confirm", title, message },
        false,
        (response) => "confirmed" in response ? response.confirmed : false,
        opts?.timeout,
        opts?.signal,
      ),
      input: (title, placeholder, opts) => this.requestExtensionUi(
        { method: "input", title, ...(placeholder !== undefined ? { placeholder } : {}) },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      editor: (title, prefill, opts) => this.requestExtensionUi(
        { method: "editor", title, ...(prefill !== undefined ? { prefill } : {}) },
        undefined,
        (response) => "value" in response ? response.value : undefined,
        opts?.timeout,
        opts?.signal,
      ),
      notify: (message, type) => {
        this.options.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "notify",
          message,
          notifyType: type,
        });
      },
      onTerminalInput: () => () => {},
      setStatus: (key, text) => {
        if (text === undefined) this.extensionStatuses.delete(key);
        else this.extensionStatuses.set(key, text);
        this.rememberExtensionStatuses();
        this.options.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "setStatus",
          statusKey: key,
          statusText: text,
        });
        this.scheduleExtensionFrameRender();
      },
      setWorkingMessage: () => {},
      setWorkingVisible: () => {},
      setWorkingIndicator: () => {},
      setHiddenThinkingLabel: () => {},
      setWidget: (key, content, options) => {
        if (!this.options.isAlive() || this.extensionWidgetsResetting) return;
        if (typeof content === "function") {
          this.setExtensionWidgetFactory(
            key,
            content as unknown as ExtensionWidgetFactory,
            options,
          );
          return;
        }
        if (content !== undefined && !Array.isArray(content)) return;
        if (content === undefined) {
          this.clearExtensionWidget(key);
          return;
        }
        const generation = this.activeExtensionWidgets.has(key)
          ? this.clearExtensionWidget(key)
          : this.nextExtensionWidgetGeneration(key);
        if (this.extensionWidgetGenerations.get(key) !== generation) return;
        this.extensionWidgets.set(key, {
          key,
          lines: content,
          placement: options?.placement ?? "aboveEditor",
        });
        this.options.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "setWidget",
          widgetKey: key,
          widgetLines: content,
          widgetPlacement: options?.placement,
        });
      },
      setFooter: (factory) => this.setExtensionFrame(
        this.footerSlot,
        factory,
        (footer) => (tui, theme) => footer(tui, theme, this.footerData()),
      ),
      setHeader: (factory) => this.setExtensionFrame(
        this.headerSlot,
        factory,
        (header) => (tui, theme) => header(tui, theme),
      ),
      // The tab shows the project, which AppShell keeps in place; a title per session
      // would be state of its own (#1534, not merged), so this does nothing, as documented.
      setTitle: () => {},
      custom: <T = unknown>(factory: unknown, options?: unknown) => this.requestExtensionCustomUi<T>(factory, options),
      // pi's RPC mode has no paste and sends set_editor_text; its TUI inserts at the
      // caret. The page is the TUI's editor here, so it gets an event of its own.
      pasteToEditor: (text) => {
        this.options.emit({ type: "editor_paste", text });
      },
      setEditorText: (text) => {
        this.options.emit({
          type: "extension_ui_request",
          id: randomUUID(),
          method: "set_editor_text",
          text,
        });
      },
      getEditorText: () => "",
      addAutocompleteProvider: () => {},
      setEditorComponent: (factory) => {
        if (!this.options.isAlive() || this.framesDisposed || this.framesResetting) return;
        this.editor.set(factory);
      },
      getEditorComponent: () => this.editor.factory,
      get theme() { return extensionUiTheme(); },
      getAllThemes: () => [],
      getTheme: () => undefined,
      setTheme: () => ({ success: false, error: "Theme switching is not supported in Pi Web extension UI yet" }),
      // pi's "expand tool output" key (Ctrl+O) has no counterpart here: each tool card, and each
      // widget in the status bar, opens with a click of its own. Widgets read this to choose
      // between a short form and the whole list, and an open widget is the whole one (#2645).
      getToolsExpanded: () => true,
      setToolsExpanded: () => {},
    };
  }

  /**
   * The Stop signal extension dialogs answer to, renewed when an earlier Stop left it aborted
   * (Stop rejects every dialog shown under it). A `session_before_*` hook needs it renewed too:
   * pi's runner logs a handler that throws and goes on as if it had not answered, so a guard's
   * "Fork anyway?" would never show and the fork would go through.
   */
  /** Stop: every dialog shown under the current signal is rejected with `reason`. */
  stopExtensionUi(reason: unknown): void {
    this.extensionUiAbortController.abort(reason);
  }

  renewExtensionUiStop(): AbortSignal {
    if (this.extensionUiAbortController.signal.aborted) {
      this.extensionUiAbortController = new AbortController();
    }
    return this.extensionUiAbortController.signal;
  }

}
