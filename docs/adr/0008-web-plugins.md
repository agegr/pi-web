# 0008 — A web plugin is a pi package's browser half, answering through `ctx.ui.custom`

## Status

Proposed. If accepted, it replaces the "plugin or UI-slot system" example in
CONTRIBUTING's out-of-scope list with this ADR's narrower rule. Not implemented.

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
- **The core files churn.** Over the last 30 days `rpc-manager.ts` had 42
  commits, `ChatWindow.tsx` 34, `MessageView.tsx` 32 and `AppShell.tsx` 28,
  although fixes outnumbered features 199 to 56. Features are settling but the
  code is not, so no contract can expose React components, hooks or wrapper
  state.
- **The npm package ships a prebuilt `.next`.** A plugin cannot be compiled into
  the bundle. It has to load at run time.
- **Extensions must behave the same in the CLI** (AGENTS.md). No `ctx.ui.*`
  option or `extension_ui_request` field may exist only for pi-web.

## Decision

1. **A web plugin is a pi package with a `piWeb` key.** The key sits in the
   package's own `package.json` beside `pi`. There is no new config file and no
   new key in pi's `settings.json`. Distribution is pi's: the package installs,
   updates and is removed in Settings › Plugins (`/api/plugins`), and it is listed
   in pi's gallery under the `pi-package` keyword with its changelog.

   ```json
   {
     "name": "pi-ask-user",
     "keywords": ["pi-package"],
     "pi": { "extensions": ["./extension.ts"] },
     "piWeb": {
       "apiVersion": 1,
       "toolCards": { "ask_user": "./web/ask-user.html" }
     }
   }
   ```

   Version 1 has one kind of entry, `toolCards`: a tool name mapped to an HTML file
   in the package.

2. **A card is active only where pi registered its tool from that package.** pi-web
   keeps no plugin switch, list or trust check of its own. A session's card for
   `ask_user` exists only while that session has a tool named `ask_user` whose
   `sourceInfo` (`session.getAllTools()`: `source`, `scope`) is the package that
   declares the card. pi-web finds the package's root through
   `DefaultPackageManager.resolve()` (each resource's `metadata.packageRoot`;
   missing sources skipped, never installed) and reads `piWeb` from there. A tool
   from a standalone extension file has no package and gets no card.

   So every case where pi would not load the extension also turns the card off,
   by pi's own rule:
   - the package or its extension disabled or filtered out
   - a project package in an untrusted folder
   - Chat only
   - a side chat's tool allow-list
   - a subagent profile without the tool

   And another package's tool of the same name never borrows the card.

3. **The extension half stays an ordinary pi extension.** It registers the tool,
   asks through `ctx.ui`, and works unchanged in the pi CLI. The web half only
   changes how pi-web shows that tool and how the person answers it. Nothing in the
   web half can change what the agent does, so tools, prompts and session contents
   stay pi's.

4. **The web half runs in a sandboxed iframe.** pi-web serves the card's files from
   `GET /api/web-plugins/<sessionId>/<toolName>/<path>`. The route resolves the
   package root by point 2's rule for that session, so it serves nothing pi did not
   load there. It passes the same web password check as every route and serves only
   regular files inside that root.
   The frame is `sandbox="allow-scripts"` without `allow-same-origin`, under a CSP
   with `connect-src 'none'`. It has no cookies, no `/api`, no network and no access
   to the page. It talks to pi-web only through the `postMessage` bridge in point 6.
   This makes the contract a set of messages, so pi-web can refactor
   `MessageView` or `ChatWindow` without breaking plugins. A broken plugin breaks
   only its own card.

5. **The plugin owns the card's body; pi-web keeps its frame.** The tool card's
   header, status, timing, Process details folding, copy and search stay pi-web's.
   The iframe takes the body's place, both while the tool runs and after it
   finishes. An entry that fails to load, or that names an `apiVersion` pi-web does
   not speak, falls back to the default tool card.

6. **Bridge, version 1.** Messages are JSON. Anything a plugin sends past a size cap
   (64 KiB) is dropped.

   - Host to plugin:
     - `init`: `apiVersion`, `locale`, the theme's resolved CSS variables (`--bg`,
       `--text`, `--accent`, …, as in `app/globals.css`), and `tool`: `toolCallId`,
       `name`, `args`, `status` (`running`, `done` or `error`), plus `result`
       (`content` and `details`) once it exists.
     - `update`: the same fields when the theme, status or result changes.
     - `interaction`: `{ requestId }` when the tool is waiting on an answer the
       plugin may give (point 7), and `{ requestId: null }` when that ends.
   - Plugin to host:
     - `ready`
     - `resize`: `{ height }`, capped by the host.
     - `answer`: `{ requestId, value }`
     - `cancel`: `{ requestId }`

7. **Answers go through `ctx.ui.custom`, not a side channel.** The extension opens its
   TUI component with `ctx.ui.custom` as it does for the CLI. Inside the factory,
   before its first `await`, it emits `pi-web/v1/claim-ui` with `{ toolCallId }` on
   pi's event bus (`pi.events`). The factory's `done` is the only way an answer
   reaches the extension, in the CLI and in pi-web alike.

   - **pi-web's side.** pi-web passes its own `createEventBus()` to the resource
     loader (`eventBus` in `DefaultResourceLoaderOptions`). pi-web calls each
     factory itself, and the bus delivers synchronously (a Node `EventEmitter`), so
     a claim emitted during the synchronous part of that call belongs to that
     request. A claim is honoured only when `toolCallId` is a running call of a
     tool that has an active card by point 2's rule, so the tool was registered by
     the package that declares the card.
   - **A claimed request stays a pending custom request** in `pendingUiRequests`.
     The awaiting-input dot, browser and push notifications, keeping a hidden tab's
     stream, replay to a reloaded or second page, and Stop (`done(undefined)`) all
     work as they do today. The only differences: the ANSI panel is not drawn, the
     card's iframe gets `interaction`, and the page answers with a new client
     command that carries the JSON value to `done(value)`. The command is accepted
     only for a claimed request.
   - **Fallback costs nothing.** The TUI component exists either way. If the frame
     does not send `ready` in time, or fails to load, pi-web draws the panel and
     forwards keys as it does today.
   - **The event bus is the only pi-web convention in the extension half.** It uses
     pi's public bus, adds no `ctx.ui` option and no `extension_ui_request` field,
     and the CLI ignores the message. It is versioned by its channel name.

8. **Out of version 1:** panels or tabs, server routes, Settings sections,
   composer or sidebar slots, CSS injection and themes. The composer and sidebar
   still change too often to expose. A server route runs code in the server with
   more reach than an extension needs. Themes stay out under CONTRIBUTING's
   appearance rule. Each can be decided later, against what version 1 teaches.

9. **Compatibility.** A breaking change to the bridge or the claim takes a new
   `apiVersion` and channel name. pi-web keeps speaking the previous version for at
   least one minor release and says so in the release notes.

## The example: `pi-ask-user`

The first plugin is an `ask_user` tool, kept in its own package so pi-web still
ships no tools of its own. pi-web's tests use a small fixture package.

- **Schema**, after Claude Code's AskUserQuestion: 1 to 4 questions, each with a
  `question`, a short `header`, 2 to 4 options with `label` and `description`, and
  `multiSelect`. "Other" with free text is added by the UI, never by the model.
  An option may carry an optional `preview` (code or a sketch).
- **Extension half**: `execute()` opens the questionnaire with `ctx.ui.custom`, as
  pi's example does, and emits the claim. It returns the answers as text for the
  model and as `details` for the card. A cancelled dialog returns "the user
  declined to answer".
- **Web half**: one HTML file. Tabs per question; options with descriptions; radio
  buttons or checkboxes; "Other" with a text field; a preview pane; arrow keys,
  number keys, Enter and Esc. After the answer, the same file shows a one-line
  summary that expands to the full questions and answers.
- **What it proves**: rendering from `args` and `result`, an answer through
  `done`, the awaiting-input state, replay after a reload, Stop, the fallback,
  theme following, and the card going away wherever pi does not register the
  package's tool (disabled, untrusted, Chat only, side chat).

## Consequences

- CONTRIBUTING: the "plugin or UI-slot system" example becomes "UI slots beyond
  ADR 0008". README gets a short "for forks" section: an extension first, a web
  plugin for its display, a pull request for fixes.
- New code:
  - `app/api/web-plugins/[...path]/route.ts`
  - a resolver from a session's tools (`sourceInfo`) to their package's root
    (`resolve()`'s `packageRoot`) and its `piWeb` entries
  - the bridge and the frame in the tool card
  - the claim and the answer command in `lib/rpc-manager.ts`
  - a topic note in `docs/agents/`
- What it does not solve: packaging and branding forks, and forks that change
  layout, sidebar or composer. Changes the CLI would also want still belong
  upstream. If pi adds a structured question API, `ask_user` can move to it, and
  pi-web draws that request natively without a plugin.

## Open questions

- **A factory that awaits before it claims.** Should the claim also be honoured
  while the component is being built, or must it stay strictly synchronous?
- **iOS 16.2 Safari.** Check the iframe's height and focus with the on-screen
  keyboard.
- **The composer while a claimed card waits.** Should it behave as it does beside
  an open custom panel today, or should the card take focus and the composer stay
  disabled until the answer?
