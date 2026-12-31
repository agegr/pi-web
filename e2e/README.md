# CI and browser regression tests

Adapted from @Nuctori's CI/E2E proposal in #617 and #599. The performance
scanner, reverse reader, sidebar changes, and timing benchmarks are not included.

```sh
npm ci
npx playwright install chromium
npm run test:e2e
```

The script starts and stops its own Turbopack dev server on an available
loopback port. Run it in a checkout without an active dev server; Next.js
shares `.next/dev/lock` within a checkout. All fixtures are created before
startup in a temporary `PI_CODING_AGENT_DIR` and removed on completion.
No model credentials or existing Pi sessions are needed: the agent dir's
`models.json` gives one model that is never called, so fresh composers show
as they do for a user with a model rather than the provider list. Git is required for
the linked-worktree fixture.

CI runs lint, type checking, and unit tests in one job. A separate job builds
the application in a clean checkout and runs the same browser tests with
`E2E_SERVER_MODE=start` against `next start` (through `bin/next-server.js`). Do not build in a checkout used
for development.

Coverage:

- A PDF link with `#page=` opens the viewer at that page, a plain link to the
  same file clears it, and the first jumps again (`pdf-page-fragment.mjs`, run
  after `run.mjs` with a server of its own: it needs the full Chromium, since
  the headless shell has no PDF viewer).
- A 5,000-message session opens with exactly the last 50 entries, bounded
  detail/context responses, and no browser errors.
- Desktop and mobile scrolling load two consecutive older pages. Each response
  has the expected IDs, no gaps or duplicates, and the messages appear once in
  the chat. A small session checks pagination through the root.
- Branch context follows the selected leaf and excludes the other branch.
- Markdown, code blocks, and real tool-call/tool-result blocks render.
- Chat width and font size persist, existing drafts resize, and short settings
  panels keep every language option reachable on desktop and mobile.
- Interface/chat and monospace font lists and weights apply live, survive
  refresh, sync between tabs and reset independently without changing width or
  font size. Headings and Markdown emphasis retain their weights.
- On a desktop the sidebar shows the files below the sessions; Settings ›
  General › File browser brings back the Sessions | Files tabs and returns,
  without remounting the file tree (its file search keeps its query).
- The Files height and both panel widths survive a reload independently in
  each browser tab. A fresh tab starts with the last sizes the user chose.
- Tab and Shift+Tab go through the buttons a sidebar row shows on hover or
  keyboard focus (a project header's, a session's) and skip the file rows'; a
  mouse click leaves them hidden.
- The saved layout is in the first frame that shows the sidebar: the list's
  mode, the folded files, the sidebar's width, the panel with its terminal
  (`sidebar.mjs`, 1400px).
- Unknown sessions and paths outside the fixture project are rejected.
- In a production build, no request that carries the build's public preview mode
  id gets past `proxy.ts` (`proxy-bypass.mjs`).
- Settings › General's theme swatches (`themes.mjs`, a desktop and two phone
  widths, each in its own context): every theme applies its palette, class and
  `color-scheme`, is stored, and its name fits its swatch. The desktop run also
  checks each palette's text contrast (WCAG AA), a reload keeping the choice,
  System following the browser's scheme, and the arrow keys.
- Sidebar sessions open in browser tabs (`session-navigation.mjs`, desktop
  Chromium, one context so tabs share storage): a plain click and Enter
  select in place without a page load; Ctrl+click, middle-click and the row
  menu's Open in new tab (right-click, ⋯, T; just before Delete) open the clicked row's session in
  a new tab while the original keeps its own; Copy session ID (right-click)
  copies the clicked row's id and opens nothing; both tabs keep their session
  through reloads; pinned and archived rows link the same way; nothing
  creates, copies or prompts a session; a missing session's link selects none
  in a fresh profile; a keyboard Fork puts focus on the copy row's link.
- Project groups offer Open in new tab (`project-navigation.mjs`, desktop
  and mobile Chromium): the current linked worktree, another project's root,
  and a pinned project without sessions open as fresh composers. Reload keeps
  that destination, not a remembered session. The original tab keeps its
  session, directory, draft, files and group expansion; + still opens in the
  same tab, and no session is created, copied, prompted or stopped. An
  unavailable directory shows the validation error instead of another session.
- The model picker, with a synthetic catalog: on a phone, a simulated keyboard
  (visual viewport shrink, pan, a late height with no event) keeps the same
  filter focused and the list in the visible viewport, sideways pan included.
  Native phone keyboards and iOS auto-zoom still need real-device verification.
- Settings › Models drags a custom provider's models within it (never into
  another provider) and moves them with Alt+↑/↓, keeps the moved row focused,
  keeps the selected model open and its row mounted while it is edited, sorts
  shown names once with A–Z, appends later additions, and saves only the changed array order
  while preserving rename tracking (`model-order.mjs`, desktop and phone widths,
  mocked config routes).
- `/compact` leaves the composer focused and accepts the next draft while its
  POST is pending, on desktop and phone widths. The compaction response is mocked;
  no model is called (`composer-focus.mjs`).
- Text typed at full speed reaches the composer with no character lost
  (`composer-focus.mjs`).
- PageUp and PageDown in the composer scroll the transcript, keep the caret, and
  stay with a draft taller than its box (`composer-focus.mjs`).
- A local extension checks dialog keyboard navigation, Esc cancellation,
  collapse/expand draft preservation, countdown display, server-side expiry,
  and that `setEditorText` replaces the composer's draft while `pasteToEditor`
  inserts at the caret.
- A next message suggested by a local extension's editor (`editor-suggestion.mjs`,
  1280 and 390px) shows in the empty composer, whole when it wraps; typing hides
  it; Tab (on a phone, the button) fills it in without sending; Esc dismisses
  it; it survives a reload. No model is called.
- A session whose folder is gone shows the "Project folder not found" banner
  with Copy to another project…; the directory picker's choice copies it there
  (pi 1.5.2's Fork), the copy opens with the refused prompt still in its
  composer, and the source stays (`missing-cwd-fork.mjs`, 1280 and 390px). A
  chat in a removed worktree, whose models load from its repository, shows the
  banner too, before any prompt.
- A session's row menu copies it to a project of the sidebar's list, or to a
  folder from the directory picker (its own is refused there); the source stays
  open, and the toast opens the copy (`copy-to-project.mjs`, 1280 and 390px).
- A renamed project's session links its old path to the new folder from that
  banner (Link to new location…): the session keeps its id, draft and file, and
  the project's other session is back too (`missing-cwd-link.mjs`, 1280 and
  390px).
- A new session never starts in a folder the sidebar knows is gone
  (`missing-cwd-new-session.mjs`, 1280 and 390px): from a removed
  `<repo>-worktrees/` worktree's session, New starts in the repository at
  once; from a removed plain project folder's session, New (its tooltip says
  the folder is gone), the project's "+" and Ctrl+Alt+N open "Select
  directory". Cancel keeps the session selected and gives focus back; the
  chosen folder gets the fresh composer. Another project's "+" and New in a
  folder that exists start at once. No session is created.
- The production assistant header keeps its height and numeric columns when streaming metrics appear, update and disappear. Static component renders cover digit boundaries with proportional and monospace fonts, without a live model. Run this check alone with `node e2e/streaming-metrics.mjs` (1280, 390 and 320px).
- The selected-text popover (`quote-selection.mjs`, 1280px): it opens for a drag
  from the transcript released in the margin, over the composer or outside the
  window, quotes only the transcript's text, closes on a click on the selected
  text, and stays closed after Escape on a click elsewhere. In a file's
  Markdown preview (beside the chat, expanded and at 390px) the quote names the
  file and the caret lands after it in the composer.
- Android's Back in a browser that never passes it to a `CloseWatcher`
  (`back-button.mjs`, 390px with Opera's user agent): one Back each closes the
  file panel, a menu sheet, the drawer, Settings' levels and the diagram
  viewer; Forward opens nothing; a session picked in the drawer keeps its
  address through a reload; with nothing open, Back leaves the page.

Model prompts, live model streaming, and agent execution are outside this suite.
Failures save a screenshot, Playwright trace, and server log under
`test-results/e2e/`; CI uploads that directory. Open a trace with
`npx playwright show-trace test-results/e2e/trace.zip`.
