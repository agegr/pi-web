# 0008 — A web plugin is a pi extension's browser half, registered from the extension

## Status

Accepted and implemented. CONTRIBUTING's out-of-scope list now names "UI slots beyond
an extension's web card" instead of "a plugin or UI-slot system". Maintainer notes
are in `docs/agents/web-plugins.md`; the author's guide is in `docs/integrations.md`.

Amended 2026-11-30: extensions are bound with `ctx.mode` `"tui"` (point 10,
implemented).

Amended 2026-12-01: a command's `custom()` can claim a card too, and choose to
float like the extension panel or stay in a right-panel tab (see "A command's
card", implemented).

Amended 2026-12-29: a command's card can open a binary channel to its extension
(see "A card's binary channel", implemented).

Amended 2026-12-30: an extension can declare one settings entry for a provider it
registered (`pi-web/v1/provider-action`), drawn as a button in that provider's
detail pane (see "A provider's settings entry", implemented).

## Context

- **Forks carry their changes in the core files.** On 2026-11-28, 58 of the 150
  most recently pushed forks had commits of their own. 43 of them changed
  `components/AppShell.tsx`, 40 `ChatWindow.tsx`, 35 `SessionSidebar.tsx`, 33
  `ChatInput.tsx` and 25 `lib/rpc-manager.ts`. Many are 50 to 1000+ commits
  behind main, and several keep their own upstream-sync guides or scripts. Some
  of these changes could be pi extensions, some are packaging or branding, and
  some are other products built on pi-web. A recurring one is drawing an
  extension's interaction in the browser's own controls, such as question cards
  for `ask_user`-style tools.
- **pi can only express such a question as a TUI component.**
  `ctx.ui.select(title, options: string[])` has no option descriptions, no
  multi-select and no several questions at once. pi's own
  `examples/extensions/questionnaire.ts` therefore draws its form with
  `ctx.ui.custom`. pi-web runs that component on the server and streams its ANSI
  lines to the page (`requestExtensionCustomUi()` in `lib/rpc-manager.ts`), so the
  page shows a terminal-looking panel.
- **pi already has an extension system, and authors know it.** An extension is
  one TypeScript module whose default export takes `pi: ExtensionAPI`. jiti loads
  it, no build step. It registers everything in code (`registerTool`,
  `registerCommand`, `ctx.ui.*`). It ships in a package or as a standalone file in
  `~/.pi/agent/extensions/` or `.pi/extensions/`, and `/reload` loads it again.
  Its UI is a component: a factory gets `theme` and `done` and returns something
  with `render` and `dispose`. A web half should be written the same way and use
  every one of those mechanisms rather than add its own.
- **The core files churn.** Over the last 30 days `rpc-manager.ts` had 42
  commits, `ChatWindow.tsx` 34, `MessageView.tsx` 32 and `AppShell.tsx` 28,
  although fixes outnumbered features 199 to 56. Features are settling but the
  code is not, so no contract can expose React components, hooks or wrapper
  state.
- **The npm package ships a prebuilt `.next`.** A plugin cannot be compiled into
  the bundle. It has to load at run time.
- **pi-web told extensions it was pi's RPC mode.** It bound them with
  `ctx.mode` `"rpc"`. pi's docs tell authors to guard `ctx.ui.custom()` with
  `ctx.mode === "tui"`, because pi's own RPC mode answers `custom()` with
  nothing. So an extension written to the docs never opened the component pi-web
  can draw: 13 of pi's examples, `pi-dynamic-workflows` (#1551), and every card
  this ADR describes, unless its author left the guard out.
- **Extensions must behave the same in the CLI** (AGENTS.md). No `ctx.ui.*`
  option, `extension_ui_request` field or tool-definition field may exist only for
  pi-web.

## Decision

1. **The web half is registered from the extension's own default export.** There
   is no manifest key, no config file and no pi-web install step. Whatever pi
   loads can carry a web half: a package, a standalone extension, a project
   extension. Distribution stays pi's: Settings › Plugins, pi's gallery under the
   `pi-package` keyword, changelogs, `/reload`.

   ```ts
   // extension.ts: the same file the pi CLI loads
   export default function (pi: ExtensionAPI) {
     pi.registerTool({
       name: "ask_user",
       parameters: QuestionsSchema,
       async execute(toolCallId, params, signal, onUpdate, ctx) {
         const answers = await ctx.ui.custom((tui, theme, kb, done) => {
           pi.events.emit("pi-web/v1/claim-ui", { toolCallId });
           return new QuestionnaireComponent(params, theme, done); // the CLI's TUI, unchanged
         });
         return toResult(answers);
       },
     });

     pi.events.emit("pi-web/v1/tool-card", { tool: "ask_user", entry: "./web/ask-user.ts" });
   }
   ```

2. **The `pi-web/v1/*` messages on pi's event bus are the only pi-web
   convention in the extension.**
   - `pi-web/v1/tool-card` `{ tool, entry }` registers a card for a tool.
   - `pi-web/v1/claim-ui` `{ toolCallId }` hands one `ctx.ui.custom` request to
     that card (point 7). From a command,
     `{ entry, placement, props, onMessage, onConnect }` names the card itself (see
     "A command's card" and "A card's binary channel").
   - `pi-web/v1/provider-action` `{ provider, label, command }` names one button
     in that provider's detail pane (see "A provider's settings entry").

   All use pi's public `pi.events`, which the CLI ignores. No `ctx.ui` option, no
   `extension_ui_request` field and no tool-definition field is added. The version
   is in the channel name. An optional helper package may give their TypeScript
   types and wrap the claim (`ctx.ui.custom(webCustom(pi, toolCallId, factory))`),
   but the messages are the contract and an extension needs no dependency to send
   them.

3. **pi decides where a card exists; pi-web keeps no plugin state.**
   - **Listening before load.** pi-web passes its own `createEventBus()` to each
     session's resource loader (`eventBus` in `DefaultResourceLoaderOptions`) and
     subscribes before extensions load. pi caches extension modules but runs their
     factories on every load, so each session, and each reload, registers again.
     The last registration for a tool wins: a reload sends the same one again, so
     nothing has to be cleared.
   - **When a card is active.** A registration is resolved when it is used, not
     when it is sent. It is active only while the session has a tool of that name.
     Its `entry` resolves against that tool's own root, found from the tool's
     `sourceInfo` (`session.getAllTools()`):
     - for a package, its `sourceInfo.baseDir`, which pi's package manager sets
       to the package root;
     - otherwise, the extension's own folder: `sourceInfo.path` when pi names a
       directory, else that file's directory. Never pi's shared extensions folder
       or the agent dir, which is what `baseDir` is for an auto-discovered
       extension.

     The entry must stay inside that root, so a registration can never point at
     files outside the tool's own package or folder, and the card's route never
     reaches past `/api/files`' allow-list.
   - **What follows from pi's own rules.** The card is gone wherever pi does not
     load the extension or register the tool:
     - the package or extension disabled or filtered out
     - a project extension in an untrusted folder
     - Chat only
     - a side chat's tool allow-list
     - a subagent profile without the tool
   - **A session read without a runtime** draws its past calls with the cards its
     folder's last normal session loaded in this server process. After a restart,
     nothing is remembered until a session starts there, and those calls show the
     default card.

4. **The browser half is a module written like a `ctx.ui.custom` factory.**

   ```ts
   // web/ask-user.ts
   export default function askUserCard(card: ToolCard) {
     // card.el: the card body's element
     // card.tool: { toolCallId, name, args, status, result }
     // card.theme: the app theme's CSS variables, already applied to the frame
     // card.locale
     // card.waiting: true while a claimed request is open
     // card.done(value): only while waiting; reaches the extension's done(value)
     // card.cancel(): only while waiting
     render(card.el, card.tool.args);
     return {
       update(next: ToolCard) { /* status, result, theme or waiting changed */ },
       dispose() {},
     };
   }
   ```

   - **The public contract** is this module shape and the two messages. The
     iframe, its shell page and the `postMessage` bridge are pi-web's own and may
     change in any release.
   - **Files.** `.js` and `.mjs` are served as they are. `.ts` gets its types
     stripped by Node's `module.stripTypeScriptTypes()` (erasable syntax only, the
     same rule as Node's type stripping; Node ≥ 22.19 is already required), cached
     by modification time. The module is one self-contained file: the frame imports
     it from a blob URL (point 5), so its imports do not resolve. Bundle a bigger
     card first.

5. **The module runs in a sandboxed iframe.**
   - **The route.** `GET /api/web-plugins?session=&cwd=` lists the session's card
     tools, and `&tool=` returns one card's module. Both resolve by point 3, read
     only a regular file inside the tool's real folder, start no session, and pass
     the same web password check as every route.
   - **The sandbox.** The shell is a `srcDoc` frame with `sandbox="allow-scripts"`
     and without `allow-same-origin`, like the HTML preview. Its CSP has
     `default-src 'none'`, inline and `blob:` scripts, inline styles, `data:` and
     `blob:` images, and `connect-src 'none'`. It has no cookies, no `/api`, no
     network and no access to the page.
   - **The bridge.** The page fetches the module (same origin, so the password's
     cookie goes with it) and posts it to the frame, which imports it from a blob
     URL. An opaque-origin frame fetching a module URL itself would send no
     cookie. The shell applies the theme and passes messages both ways. pi-web
     accepts a message only from that frame (`event.source`), and an answer only
     as JSON up to 64 KiB.

   A broken plugin breaks only its own card, and pi-web can refactor `MessageView`
   or `ChatWindow` without touching plugins.

6. **The plugin owns the card's body; pi-web keeps its frame.** The tool card's
   header, status, timing, Process details folding, copy and search stay pi-web's.
   The module takes the body's place, both while the tool runs and after it
   finishes. A module that fails to load or throws falls back to the default tool
   card.

7. **Answers go through `ctx.ui.custom`, not a side channel.** The extension opens its
   TUI component with `ctx.ui.custom` as it does for the CLI and, before the
   factory's first `await`, emits the claim. The factory's `done` is the only way an
   answer reaches the extension, in the CLI and in pi-web alike.

   - **Tying the claim to its request.** pi-web calls each factory itself, and the
     bus delivers synchronously (a Node `EventEmitter`), so a claim emitted during
     the synchronous part of that call belongs to that request. A claim is honoured
     only when `toolCallId` is a running call of a tool with an active card
     (point 3).
   - **A claimed request stays a pending custom request** in `pendingUiRequests`.
     The awaiting-input dot, browser and push notifications, keeping a hidden tab's
     stream, replay to a reloaded or second page, and Stop (`done(undefined)`) all
     work as they do today. The only differences:
     - the ANSI panel is not drawn;
     - the card gets `waiting`;
     - `card.done(value)` goes to the server as a new client command, accepted only
       for a claimed request, which calls `done(value)`.
   - **Fallback costs nothing.** The TUI component exists either way. If the card
     does not start in time, or fails, pi-web draws the panel and forwards keys as
     it does today.

8. **Out of version 1:** panels or tabs, server routes, Settings sections,
   composer or sidebar slots, CSS injection and themes. The composer and sidebar
   still change too often to expose. A server route runs code in the server with
   more reach than an extension needs. Themes stay out under CONTRIBUTING's
   appearance rule. Each can be decided later, against what version 1 teaches.

9. **Compatibility.** A breaking change to the messages or the module shape takes
   `pi-web/v2/...` channels. pi-web keeps v1 for at least one minor release and says
   so in the release notes.

10. **Extensions are bound with `ctx.mode` `"tui"`.** `ctx.mode` answers "can I
    draw a TUI component?", and in pi-web the answer is yes: `custom()` is drawn
    in the extension panel and factory widgets are drawn from their lines. It
    reverses the comment on #1551 that pi-web must not report a mode it is not in;
    that comment assumed the cost would fall on extensions branching on the mode,
    and checking them showed the reverse. What `"tui"` turns on, checked in the
    browser:
    - pi's own tic-tac-toe example, unchanged, plays several rounds through one
      long-lived `custom()` in the extension panel, with the gaps "A command's
      card" below names.
    - `/mcp login` opens pi's TUI sign-in view in the panel: its link opens,
      pasting the redirect URL works, Esc cancels. A bare `/mcp` still opens
      Settings › MCP.
    - An extension that hands the terminal over (`tui.stop()`, a child with
      inherited stdio, `tui.start()`: pi's `interactive-shell` example) gets a
      `tui` whose `stop()` and `start()` throw a named error before it spawns
      anything. `custom()` then resolves `undefined`, as pi's RPC mode does, and
      the extension reports its own failure. One that spawns with inherited stdio
      without `tui.stop()` would block the server; nothing can guard that.

    Input events keep `source: "rpc"`: that field says where the text came from,
    not what can be drawn.

## The example: `pi-ask-user`

The first plugin is an `ask_user` tool, kept in its own package so pi-web still
ships no tools of its own. It lives in this repository, in `examples/pi-ask-user/`,
so a change to the messages or the module shape changes it in the same pull
request, and pi-web's tests install it as pi installs a local package. The npm
package ships none of `examples/`. The same folder also works copied into
`~/.pi/agent/extensions/`, where pi reads its `package.json` manifest. It moves
to a repository of its own once the contract settles. Until then both examples
are published to npm from their folders (`@agegr/pi-ask-user`,
`@agegr/pi-tic-tac-toe`, see `docs/release.md`), so they can be tried without a
checkout; each says what to try once, in the first session after install.

- **Schema**, after Claude Code's AskUserQuestion: 1 to 4 questions, each with a
  `question`, a short `header`, 2 to 4 options with `label` and `description`, and
  `multiSelect`. "Other" with free text is added by the UI, never by the model.
  An option may carry an optional `preview` (code or a sketch).
- **Extension half** (`extension.ts`): `execute()` opens the questionnaire with
  `ctx.ui.custom`, as pi's example does, and emits the claim. It returns the
  answers as text for the model and as `details` for the card. A cancelled dialog
  returns "the user declined to answer". Each answer is
  `{ selected, other? }`, and the extension checks the card's against the
  questions as it checks the TUI's.
- **Browser half** (`web/ask-user.ts`): tabs per question; options with
  descriptions; radio buttons or checkboxes; "Other" with a text field; a preview
  pane; arrow keys, number keys, Enter and Esc. After the answer, a one-line
  summary that expands to the full questions and answers.
- **What it proves**: registering from the extension, rendering from `args` and
  `result`, an answer through `done`, the awaiting-input state, replay after a
  reload, Stop, the fallback, theme following, `/reload`, and the card going away
  wherever pi does not register the tool (disabled, untrusted, Chat only, side
  chat).

## A command's card

Version 1 only replaces a tool call's card. A `custom()` an extension command opens
can claim a card too, with the second form of point 2's claim message. Its main use is
a UI that stays open while the agent works, such as pi's tic-tac-toe board, which plays
several rounds through one `custom()`.

- **How pi extensions do several rounds.** pi's tic-tac-toe example opens one
  `custom()` from a command and keeps it open. The component and the extension
  share state in a closure. A key in `handleInput` calls back into the extension,
  which sends `pi.sendMessage({ customType, … }, { triggerTurn: true })`. The
  agent answers with tool calls that change that state and call
  `tui.requestRender()`. `registerMessageRenderer` draws the turns in the
  transcript, and `appendEntry` plus `session_start` rebuild the state after a
  reload. All of this works in pi-web, drawn as ANSI lines in the extension panel.
- **Gaps of a TUI one, left as they are.** pi-web does not guess which `custom()`
  is long-lived: most that a command opens are settings panels and pickers, which
  keep floating as before. So while a TUI board is open the session shows awaiting
  input, and Stop closes it. An Esc outside it no longer stops the run (point 10's
  amendment).
- **The claim without a tool call.** `pi-web/v1/claim-ui` with
  `{ entry, placement, props, onMessage }` instead of `{ toolCallId }`, emitted
  from the factory's synchronous part as in point 7. It maps onto the component pi
  already asks the extension for:
  - `props()` is the card's `render`. It returns a JSON snapshot of the state,
    read on each render (`tui.requestRender()`, a key, a message) and posted to
    the card as `card.props`.
  - `card.send(message)` is the card's `handleInput`. It reaches the extension's
    `onMessage(message)`, which does what the component's keys do, such as
    `pi.sendMessage(…, { triggerTurn: true })`.
  - `card.done(value)` and `card.cancel()` are the factory's `done`, as in
    version 1.
  - `entry` resolves against the folder of the extension whose command is
    running, by point 3's rule. A claim outside a command handler is ignored.
- **The extension chooses the placement.**
  - `"float"`, the default, takes the extension panel's place and behaves as the
    panel: the session awaits input until it closes, and Stop closes it.
  - `"panel"` opens in a right-panel tab beside files, terminal and agents, so the
    transcript and composer stay as they are; the tab goes when the UI closes, and
    its close button is the card's `cancel()`. Once the card is on screen the
    command's prompt is handed back, so the session is idle beside it, as pi
    reports it: not running, and not awaiting input while the agent plays its
    turn. Stop stops a run and leaves the card open. A side chat's or subagent's
    tab has no panel of its own and floats it.

  A card that fails falls back to the TUI lines in the same place.
- **The example: `pi-tic-tac-toe`.** `/tic-tac-toe` opens a board placed in the
  panel; the person's move hands the turn to the agent, which plays with a tool.
- **What it changes in this ADR.** Point 8's "panels or tabs" becomes one tab,
  opened only by an extension's own `custom()`. CONTRIBUTING's out-of-scope line
  names UI slots beyond an extension's web card.

## A provider's settings entry

An extension that registered a provider can give that provider's detail pane in
Settings › Models one button, which runs one of the extension's commands. It is the
third message, `pi-web/v1/provider-action { provider, label, command }` on the same
bus: `label` is the extension's own text and `command` is its command line without
the leading `/`.

- It is read from the extension-loaded model runtime when a listing builds
  (`/api/auth/providers`), not from a session's event bus, so the provider and its
  entry appear together wherever Settings lists providers.
- The click sends `/<command>` to the open chat as a prompt and closes Settings, so
  the command's own panel or card shows. With no chat open, a session starts in the
  current folder and the command runs there. Pi Web asks `get_commands` first, so a
  command that session does not have (Chat only loads no extensions) is an error,
  never a model prompt.
- `command` is deliberately the dumbest form: Pi Web does not know what a
  "settings" screen is; the extension's command decides. The last registration for
  a provider wins, and a malformed message is ignored.
- It adds no field to pi's `registerProvider()` and no Pi Web-only configuration; a
  provider without the message looks as before. This is not a Settings section
  (point 8): Pi Web draws one button in an existing detail, and the UI behind it is
  still the extension's own command card.

## A card's binary channel

`props` and `send(message)` are JSON of at most 64 KiB, and share the session's event
stream and commands with the agent. That is enough for a board or a form. It is not
for a live picture with a pointer in it, such as this computer's screen: megabits of
video down and an input record for every pointer move up, both useless once late.

- **What the extension writes.** A command's claim may carry one more function,
  `onConnect(connection)`. pi-web calls it for each page whose card asks for a
  channel, with `{ send(bytes), close() }`, and it returns
  `{ onMessage(bytes), onClose() }`. The card's side is `card.connect({ onOpen,
  onMessage, onClose })`, which returns the same `{ send, close }`. It is a field of
  the claim message of point 2, so there is still no third message and nothing on
  `ctx.ui`, and the CLI never calls it.
- **What it promises.** Whole messages of up to 1 MiB, in the order they were sent,
  while the channel is open. Nothing is sent twice or skipped, and nothing reopens by
  itself: a lost request, a connection that went silent, or a page more than 8 MiB
  behind closes the channel, and both sides hear so. Only the two ends know how to go
  on. A video starts again at a key frame, and a key held down there must come up.
- **The frame still has no network** (point 5). The card asks its page through a
  `MessagePort`, and the page opens the channel with its own cookie. The route answers
  only for an open request of a live session whose extension gave `onConnect`, and the
  channel closes with that request. An extension gets no address, no request and no
  headers, so point 8's server routes stay out.
- **How the bytes travel** is pi-web's own and may change in any release: one streamed
  GET down, and numbered POSTs up, a few side by side, as the terminal's keys go
  (#2383). A WebSocket would be the usual choice, but a Next.js route handler takes no
  upgrade. It would need a server of its own in front of Next or on a second port,
  with a second password check, and every reverse proxy, container and phone tunnel
  would have to let it through.
- **What it costs.** An open channel holds one of the six connections a browser opens
  to a host over HTTP/1.1, so a card has one at a time.

## Consequences

- CONTRIBUTING: the "plugin or UI-slot system" example becomes "UI slots beyond
  ADR 0008". README gets a short "for forks" section: an extension first, a web
  half for its display, a pull request for fixes.
- New code:
  - `lib/web-plugins.ts`: per-session registrations, root resolution from
    `sourceInfo`, type stripping
  - `lib/web-card-shell.ts`: the frame's shell page and its messages
  - `app/api/web-plugins/route.ts`: the card list and module
  - the event bus, the two listeners, the claim, the answer command, replay and
    the card list in session state, all in `lib/rpc-manager.ts`
  - the claimed-request handling in `hooks/useAgentSession.ts`
  - `components/PluginToolCard.tsx` (the frame and bridge),
    `components/web-card-context.ts` and `hooks/useWebCards.ts`, and their use in
    `components/MessageView.tsx` and `components/ChatWindow.tsx`
  - a topic note in `docs/agents/`
- What it does not solve: packaging and branding forks, and forks that change
  layout, sidebar or composer. Changes the CLI would also want still belong
  upstream. If pi adds a structured question API, `ask_user` can move to it, and
  pi-web draws that request natively without a plugin.

## Open questions

- **`ctx.mode` and output.** A `"tui"` extension may write to `process.stdout`
  expecting a terminal. Nothing found does so outside a terminal handover, which
  now fails by name (point 10).
- **A factory that awaits before it claims.** Version 1 honours only a claim from
  the factory's synchronous part; a later one is ignored and the panel shows.
- **iOS 16.2 Safari.** Check the iframe's height and focus with the on-screen
  keyboard.
- **The composer while a claimed card waits.** The card takes focus, and an Esc
  outside it stops nothing, as beside a custom panel; the composer keeps its menus
  and can still steer. Whether it should be disabled
  until the answer is still open.
- **The helper package.** Its name, and whether it lives in this repository.
- **Upstream.** If pi gives tool definitions a frontend-neutral field for a web
  card, that field replaces the `tool-card` message. Propose it once version 1 has
  shown what the field needs.
