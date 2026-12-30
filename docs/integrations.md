# Integration Hooks

Three hooks for code that runs alongside Pi Web: a browser event for apps that embed it (an Electron wrapper, for example), a server-side registry for pi extensions, and web cards for an extension's tools and commands. None is needed to use Pi Web.

## Downstream Session Context Menu

Electron wrappers and other downstream integrations can provide a session-row
context menu without patching `SessionSidebar`. Listen for the cancelable
`pi-web:session-row-contextmenu` browser event and call `preventDefault()`
synchronously when the integration will handle it:

```js
window.addEventListener("pi-web:session-row-contextmenu", (event) => {
  event.preventDefault();
  const { id, path, cwd, name, clientX, clientY, refresh } = event.detail;

  void openSessionMenu({ id, path, cwd, name, clientX, clientY }).then((changed) => {
    if (changed) refresh();
  });
});
```

The detail object contains `id`, `path`, `cwd`, optional `name`, pointer
coordinates, and a `refresh()` callback for actions that change the session
list. If no listener cancels the extension event, Pi Web opens its built-in
session menu (pin, rename, fork, mark read or unread, archive, insert into
chat, copy session ID, open in new tab, delete) at the pointer instead of the browser's native context menu.
The row's `⋯` button always opens the built-in menu and does not dispatch the
event. Sessions not yet saved to disk get no built-in menu, so the native one
still appears for them. This hook is browser-side and independent of Pi agent
extensions.

## Extension Session Liveness

Server-side Pi extensions with detached work can prevent automatic idle
session eviction through the versioned global registry:

```js
const liveness = globalThis[Symbol.for("@agegr/pi-web/session-liveness/v1")];
const release = liveness?.version === 1
  ? liveness.register({
      name: "my-extension",
      sessionId,
      sessionFile: sessionFile || undefined,
      isActive: () => detachedJobs.size > 0,
    })
  : () => {};
```

Register once per active extension session and call the returned idempotent
`release` function on session shutdown, replacement, or reload. `isActive`
must be synchronous, cheap, and scoped to the supplied exact session id or
file. Provider errors fail safe by preserving that session. This lease only
affects automatic idle eviction; explicit shutdown and Stop fallback cleanup
still take precedence.

## Web Cards for Extension Tools and Commands

A pi extension can draw one of its tools in Pi Web's own controls instead of
the terminal panel its `ctx.ui.custom` component shows there ([ADR
0008](adr/0008-web-plugins.md)). The extension stays an ordinary pi extension:
the pi CLI loads the same file and ignores both messages below. Pi Web binds
extensions with `ctx.mode` `"tui"`, so the guard pi's docs recommend before
`custom()` (`if (ctx.mode !== "tui") …`) lets it through.

```js
export default function (pi) {
  pi.registerTool({
    name: "ask_user",
    // label, description, parameters …
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const answers = await ctx.ui.custom((tui, theme, keybindings, done) => {
        // Before the factory's first await: this request is answered by the card.
        pi.events.emit("pi-web/v1/claim-ui", { toolCallId });
        return new QuestionnaireComponent(params, theme, done); // the CLI's TUI
      });
      return { content: [{ type: "text", text: format(answers) }], details: { answers } };
    },
  });

  pi.events.emit("pi-web/v1/tool-card", { tool: "ask_user", entry: "./web/card.ts" });
}
```

[`examples/pi-ask-user`](../examples/pi-ask-user) is a complete one: a TUI
questionnaire for the CLI, the host's own dialogs in RPC mode, and its card.

The card is a module whose default export is called like a `ctx.ui.custom`
factory:

```ts
export default function askUserCard(card) {
  // card.el        the card body's element
  // card.tool      { toolCallId, name, args, status: "running" | "done" | "error", result? }
  // card.theme     the app theme's CSS variables (--bg, --text, --accent, --success, …), already applied
  // card.colorScheme, card.locale
  // card.waiting   true while a claimed request is open
  // card.done(v)   while waiting: the extension's done(v)
  // card.cancel()  while waiting: done(undefined)
  render(card.el, card.tool.args);
  return { update(next) { /* status, result, theme or waiting changed */ }, dispose() {} };
}
```

- **Where it exists.** Only where pi registered the tool from that extension:
  a disabled or filtered package, an untrusted project, Chat only and side
  chats have no card. A session read without a runtime uses the cards its
  folder's last session loaded in this server process.
- **Files.** `entry` is resolved inside the tool's own folder (its package
  root, or its extension's directory) and must end in `.js`, `.mjs`, `.ts` or
  `.mts`. TypeScript gets its types stripped as Node does (erasable syntax
  only: no `enum`, no `namespace`). The module is one self-contained file:
  imports are not resolved, so bundle anything bigger first.
- **Sandbox.** The card runs in a `sandbox="allow-scripts"` frame without
  `allow-same-origin` and with `connect-src 'none'`: no cookies, no Pi Web API,
  no network. Inline styles, `data:` and `blob:` images work. A click in the
  card may call `requestFullscreen()`.
- **Fallback.** A card that fails to load, throws, or does not start within 5
  seconds falls back to the default tool card, and a request it was to answer
  shows the extension's own panel, where the TUI component answers it.
- **Answers** are JSON up to 64 KiB.
- **A call from a script.** When another tool makes the call
  (`ctx.executeTool()`, as a Code mode script does), its card shows under that
  tool's call while it waits for the answer, and goes once it has one.

### A command's card

A command's `ctx.ui.custom()` can be drawn by a card too. No tool registered it,
so the claim names the module, where it goes, and what feeds it:

```js
pi.registerCommand("tic-tac-toe", {
  handler: async (args, ctx) => {
    await ctx.ui.custom((tui, theme, keybindings, done) => {
      pi.events.emit("pi-web/v1/claim-ui", {
        entry: "./web/board.ts",           // inside this extension's folder
        placement: "panel",                // or "float", the default
        props: () => game,                 // JSON the card draws, read on each render
        onMessage: (message) => move(message), // what the card's send(message) delivers
      });
      return new BoardComponent(game, theme, done); // the CLI's TUI
    });
  },
});
```

The card gets `card.props` and `card.send(message)` instead of `card.tool`;
`card.done(value)` and `card.cancel()` are the factory's `done`, as for a tool.
Call `tui.requestRender()` when the state changes: that redraws the TUI and sends
the card its new props.

- **`"float"`** takes the extension panel's place, as the TUI component would:
  the session waits on the person until it closes, and Stop closes it.
- **`"panel"`** opens in a right-panel tab and keeps the chat free. The command's
  prompt is handed back once the card is on screen, so the session is idle
  beside it, and Stop leaves it open. Use it for a UI the agent works beside,
  such as a game it plays in turn. A side chat or subagent tab floats it.
- The claim counts only inside a command handler: `entry` is resolved inside
  that command's extension folder, as a tool's card is.

[`examples/pi-tic-tac-toe`](../examples/pi-tic-tac-toe) is a complete one.

### A command card's binary channel

`props` and `send(message)` are JSON, for state and actions. For bytes that keep
coming, such as video, audio or pointer moves, a command's claim can take
`onConnect` as well:

```js
pi.events.emit("pi-web/v1/claim-ui", {
  entry: "./web/screen.js",
  placement: "panel",
  // Called for each page whose card connects.
  onConnect: (connection) => {
    const capture = startCapture((frame) => connection.send(frame)); // a Uint8Array
    return {
      onMessage: (bytes) => capture.input(bytes),
      onClose: () => capture.stop(),
    };
  },
});
```

The card opens it while its request is open:

```js
const channel = card.connect?.({
  onOpen() { /* the extension's end is there */ },
  onMessage(bytes) { draw(bytes); },   // a Uint8Array of its own
  onClose() { /* show that it is gone; connect again if it makes sense */ },
});
channel?.send(new Uint8Array([1, 2, 3]));
channel?.close();
```

- **Messages** arrive whole and in order, up to 1 MiB each. A longer one throws in
  the extension and closes the channel from the card. What the card sends before
  `onOpen` waits for it. `send()` returns `false` once the channel is closed.
- **It closes for good.** Pi Web never resends and never reconnects: a lost request,
  a connection that went silent, a reload, or a page more than 8 MiB behind ends the
  channel, and `onClose` runs on the side that did not close it. In the extension,
  `onClose` always runs: stop what you started for this page there. A connection that
  dies without a word can take minutes to be noticed, so nothing should stay pressed
  or moving because no message came: have the card repeat that it still holds it.
- **Pace a steady stream yourself.** The 8 MiB limit sees a slow network, not a card that
  is busy: what its frame has not read yet waits in the page. An extension that sends at a
  fixed rate should wait for the card to say it kept up.
- **The last message** a card sends right before its own `close()` may not arrive.
- **Several pages** may show the same session: `onConnect` runs once for each, and
  the extension decides who gets what. One card has one channel; opening another
  closes the first.
- `card.connect` is missing in older versions of Pi Web, and returns `null` once the
  request is over. For a tool's card, or a claim without `onConnect`, the channel
  closes at once.
- The frame still has no network of its own, and how the bytes travel may change in
  any release.

## A provider's settings entry

An extension that registers a provider can add one button to that provider's detail
pane in Settings › Models, beside Sign in / Re-login and Delete:

```js
export default function (pi) {
  pi.registerProvider("qwenwork", { /* … */ });

  pi.events.emit("pi-web/v1/provider-action", {
    provider: "qwenwork",       // the id registerProvider() registered
    label: "Settings",          // the button's text; the extension's own i18n
    command: "qwenwork config", // the extension command, without the leading /
  });
}
```

- **What the click does.** Pi Web sends `/<command>` to the open chat as a prompt,
  then closes Settings so the command's own panel or card shows. When Settings was
  opened without a chat (a fresh page), it starts a session in the current project
  folder, shows it, and runs the command there.
- **Before it sends.** Pi Web asks the session for its commands and refuses with a
  named error when that command is not an extension command there (a Chat-only
  session loads no extensions, for example). Nothing is sent to the model instead.
- **Where it shows.** Only in the detail pane of the provider id in the message.
  The last registration for a provider wins, so a `/reload` replaces the same entry;
  a malformed message is ignored.
- **No state.** The label is the extension's text; Pi Web stores no provider
  configuration and adds no field to `registerProvider()`.

The pi CLI ignores the message.
