# 0010 — Plannotator plan mode in Pi Web's own controls

## Status

Accepted and implemented. This is a documented exception to CONTRIBUTING's
out-of-scope item "UI slots beyond an extension's web card" (see ADR 0008), limited
to the plan mode and plan review of the installed `@plannotator/pi-extension`.
Maintainer notes are in `docs/agents/sessions.md` and `docs/agents/chat-transcript.md`.

## Context

Plannotator's pi extension adds a session plan mode: the agent explores with a
restricted tool set, writes a Markdown plan, and calls `plannotator_submit_plan`,
which opens a browser review server on a loopback port. In the CLI the person
reviews that page in their browser. In Pi Web that breaks down in two ways:

- The browser page is opened by the server host, not the reader's device; from a
  phone, another machine or behind a reverse proxy `localhost:<port>` is
  unreachable.
- Pi Web has no plan-mode control or phase display; the extension's status text
  is the only sign plan mode is on.

The extension already publishes two stable contracts on pi's event bus for hosts
that want to surface this: `plannotator:request` (`action: "plan-mode"`, modes
`status` / `enter` / `exit` / `toggle`) and `plannotator:session-opened` /
`plannotator:session-closed` (with `action: "plan-review"`, `id`, `url`,
`openedAt`, outcome). Its review server exposes `/api/plan`, `/api/approve` and
`/api/deny` on loopback. The plugin itself stays unchanged.

## Decision

1. **Scope is plan mode only.** This exception covers the plan-mode switch in the
   composer and the right-panel **Plan review** tab with its approve/deny controls
   for the installed `@plannotator/pi-extension`. Code review and markdown
   annotation keep the plugin's own browser UI; no general UI-slot system is added.
   Other extensions still surface custom UI through web cards (ADR 0008).
2. **No pi-web-only extension API.** Pi Web only consumes the plugin's documented
   event-bus channels and its local HTTP server. No `ctx.ui.*` option or
   `extension_ui_request` field is added. The server keeps the plugin's
   `serverSession` nonce in memory; the page never receives it.
3. **All review traffic goes through Pi Web's server.** `GET/POST
   /api/agent/[id]/plan-review` reads `/api/plan` and posts decisions to
   `/api/approve` or `/api/deny` on `127.0.0.1:<port>` with the plugin's nonce,
   the page's `planRevision` and optional feedback. The page shows the plan with
   the existing Markdown renderer and keeps an external link to the plugin's own
   UI (whose automatic browser launch is left unchanged). This works from any
   device that can open Pi Web.
4. **Plan-mode controls mirror the plugin, not a new setting.** The composer gets
   one switch (shown when the plugin is available; a fresh composer learns that
   from the folder's settings, a live session from `plannotator_plan_mode`
   events). Pi Web adds no default-plan-mode setting. The switch reflects phase
   only through its pressed state and action hint; the extension's own status text
   remains the phase label. Changing phase refreshes the session's tool list.
5. **A dedicated panel tab is accepted for this one integration.** It is the
   smallest surface that lets a person read a long plan and decide while the chat
   stays beside it, including on a phone. The tab opens when a review appears,
   closing it only dismisses it while the review stays open (the pending bar can
   reopen it), and it closes when the review ends. The finding in code review
   proposed either this documented exception or moving to a web card; this ADR
   records the exception.

## Consequences

- CONTRIBUTING's out-of-scope list names this exception and links here.
- `lib/plannotator-host.ts` isolates the plugin coupling; if the plugin changes
  its local API or publishes a host API/web card, only this module and its routes
  need to follow.
- The right panel gains a `plan-review` tab kind, and the composer one switch;
  both are documented in the topic notes.
