// The page a web plugin's card runs in (ADR 0008): a `srcDoc` iframe with
// `sandbox="allow-scripts"` and never `allow-same-origin`, like the HTML preview. The shell
// imports the card's module from a blob URL the page hands it, calls its default export with
// the card, and talks to the page only by `postMessage`. Everything here is pi-web's own and
// may change in any release; the module shape is the contract.

/** The app theme's variables a card gets, read from the page's root. */
export const WEB_CARD_THEME_VARIABLES = [
  "--bg",
  "--bg-panel",
  "--bg-hover",
  "--bg-selected",
  "--bg-subtle",
  "--border",
  "--text",
  "--text-muted",
  "--text-dim",
  "--accent",
  "--accent-hover",
  "--accent-contrast",
  "--user-bg",
  "--tool-bg",
  "--font-ui",
  "--font-mono",
] as const;

/** A card's answer is JSON no longer than this; a bigger one is dropped. */
export const WEB_CARD_MAX_MESSAGE_CHARS = 64 * 1024;
/** The tallest a card's frame grows before it scrolls inside. */
export const WEB_CARD_MAX_HEIGHT = 720;
/** How long a card has to load its module and call back before the page gives up on it. */
export const WEB_CARD_READY_TIMEOUT_MS = 5000;

export type WebCardTool = {
  toolCallId: string;
  name: string;
  args: unknown;
  status: "running" | "done" | "error";
  result?: { content: unknown; details?: unknown };
};

export type WebCardSnapshot = {
  tool: WebCardTool;
  theme: Record<string, string>;
  colorScheme: "light" | "dark";
  locale: string;
  waiting: boolean;
};

export type WebCardHostMessage =
  | { type: "pi-web-card:init"; code: string; card: WebCardSnapshot }
  | { type: "pi-web-card:update"; card: WebCardSnapshot };

export type WebCardFrameMessage =
  | { type: "pi-web-card:ready" }
  | { type: "pi-web-card:error"; message: string }
  | { type: "pi-web-card:resize"; height: number }
  | { type: "pi-web-card:answer"; value?: unknown; cancelled?: boolean };

export function parseWebCardFrameMessage(data: unknown): WebCardFrameMessage | null {
  if (!data || typeof data !== "object") return null;
  const message = data as { type?: unknown; message?: unknown; height?: unknown; cancelled?: unknown };
  switch (message.type) {
    case "pi-web-card:ready":
      return { type: "pi-web-card:ready" };
    case "pi-web-card:error":
      return { type: "pi-web-card:error", message: typeof message.message === "string" ? message.message.slice(0, 2000) : "Card failed" };
    case "pi-web-card:resize":
      return typeof message.height === "number" && Number.isFinite(message.height)
        ? { type: "pi-web-card:resize", height: Math.max(0, Math.ceil(message.height)) }
        : null;
    case "pi-web-card:answer": {
      if (message.cancelled === true) return { type: "pi-web-card:answer", cancelled: true };
      const value = (data as { value?: unknown }).value;
      let serialized: string | undefined;
      try {
        serialized = JSON.stringify(value);
      } catch {
        return null;
      }
      if (serialized !== undefined && serialized.length > WEB_CARD_MAX_MESSAGE_CHARS) return null;
      return { type: "pi-web-card:answer", value: serialized === undefined ? undefined : JSON.parse(serialized) };
    }
    default:
      return null;
  }
}

const SHELL_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

// Plain ES2017 in the frame: old Safari (16.2) parses it, and nothing here goes through SWC.
const SHELL_SCRIPT = `
(function () {
  var root = document.getElementById("card");
  var api = null;
  var state = null;
  var started = false;
  var lastHeight = -1;
  function post(message) { parent.postMessage(message, "*"); }
  function applyTheme(snapshot) {
    var style = document.documentElement.style;
    var theme = snapshot.theme || {};
    Object.keys(theme).forEach(function (name) { style.setProperty(name, theme[name]); });
    style.colorScheme = snapshot.colorScheme === "dark" ? "dark" : "light";
    document.documentElement.lang = snapshot.locale || "";
  }
  function card(snapshot) {
    return {
      el: root,
      tool: snapshot.tool,
      theme: snapshot.theme,
      colorScheme: snapshot.colorScheme,
      locale: snapshot.locale,
      waiting: snapshot.waiting === true,
      done: function (value) {
        if (!state || !state.waiting) return false;
        state = Object.assign({}, state, { waiting: false });
        post({ type: "pi-web-card:answer", value: value });
        return true;
      },
      cancel: function () {
        if (!state || !state.waiting) return false;
        state = Object.assign({}, state, { waiting: false });
        post({ type: "pi-web-card:answer", cancelled: true });
        return true;
      }
    };
  }
  // The card's own box, not the document's: a document is never shorter than its frame,
  // so its height could grow with the card but never shrink back.
  function measure() {
    var height = Math.ceil(root.getBoundingClientRect().height);
    if (height !== lastHeight) { lastHeight = height; post({ type: "pi-web-card:resize", height: height }); }
  }
  function fail(error) {
    post({ type: "pi-web-card:error", message: String(error && error.message ? error.message : error) });
  }
  window.addEventListener("error", function (event) { fail(event.error || event.message); });
  window.addEventListener("unhandledrejection", function (event) { fail(event.reason); });
  window.addEventListener("message", function (event) {
    if (event.source !== parent) return;
    var message = event.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "pi-web-card:init" && !started) {
      started = true;
      state = message.card;
      applyTheme(state);
      var url = URL.createObjectURL(new Blob([message.code], { type: "text/javascript" }));
      import(url).then(function (module) {
        URL.revokeObjectURL(url);
        if (typeof module.default !== "function") throw new Error("A card module's default export must be a function");
        return module.default(card(state));
      }).then(function (handle) {
        api = handle && typeof handle === "object" ? handle : null;
        if (typeof ResizeObserver === "function") new ResizeObserver(measure).observe(root);
        measure();
        post({ type: "pi-web-card:ready" });
      }).catch(fail);
    } else if (message.type === "pi-web-card:update" && started) {
      state = message.card;
      applyTheme(state);
      try { if (api && typeof api.update === "function") api.update(card(state)); } catch (error) { fail(error); }
      measure();
    }
  });
})();
`;

const SHELL_STYLE = `
html, body { margin: 0; padding: 0; background: transparent; }
body { color: var(--text); font-family: var(--font-ui, system-ui, sans-serif); font-size: 13px; line-height: 1.5; }
#card { padding: 8px 10px; }
`;

export function webCardShellHtml(): string {
  return `<!doctype html><html><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${SHELL_CSP}">`
    + `<meta name="viewport" content="width=device-width, initial-scale=1">`
    + `<style>${SHELL_STYLE}</style></head>`
    + `<body><div id="card"></div><script>${SHELL_SCRIPT}</script></body></html>`;
}
