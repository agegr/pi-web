# Rich responses: design and boundaries

This is the merged implementation of the response policy (PR2), interactive component system (PR3) and declaration ecosystem (PR4) on top of the validated chart foundation (PR1). The upstream base is `agegr/pi-web@7e66847`. Ordinary Markdown, Mermaid, SVG, tables, Pi's SDK, extension API and JSONL session files remain the foundation. Nothing here publishes a remote alias, loads generated code or adds a second agent loop.

## Fit with upstream

- [PR #1156](https://github.com/agegr/pi-web/pull/1156) was declined over prompt parity and ownership of an artifact runtime. The policy is an explicit, browser-local opt-in whose text is appended to the current direct request as a normal Pi prompt section. It does not replace the core prompt or touch Chat only, subagents or side chats. No script runtime, package dependency, endpoint for generated artifacts or session format was added.
- [#2089](https://github.com/agegr/pi-web/issues/2089), [#2105](https://github.com/agegr/pi-web/pull/2105) and [#2173](https://github.com/agegr/pi-web/pull/2173) established complete-fence rendering with source fallback. The existing streaming fence check, Markdown source offsets and renderer error boundary are reused.
- [ADR 0008](../adr/0008-web-plugins.md) binds browser cards to installed extensions. That host now also discovers inert sidecar declarations beside an existing valid Web Card; there is no parallel plugin loader and no extension API field for model output.
- `demo/` stays frozen. The change stays inside the existing chat, debug, settings and extension surfaces and reuses the theme, fonts, spacing, i18n and redaction conventions.

## Layers and ownership

| Layer | Files | Responsibility |
| --- | --- | --- |
| Protocol and registry | `lib/response-registry.ts` | One field vocabulary per registered component, props schema, interactions, semantic description, examples and limits. Built-ins and external templates are registered in separate families. `signature()` and `responseExample()` are generated from this data, never a hand-kept prompt list. |
| Pure validation and state | `lib/response-runtime.ts`, `lib/response-expressions.ts` | Parse one bounded JSON tree, validate every node (including hidden branches), evaluate allowlisted expressions, resolve bindings and apply state transactions atomically. No browser, Node or React imports. |
| Static extension format | `lib/response-extension.ts` | Browser-safe schema and expansion for trusted sidecar definitions. Templates contain only inert layout/semantic nodes and scalar field placeholders. |
| Server discovery | `lib/response-extension-server.ts` in `ExtensionUiHost.getResponseExtensions()` | Read sidecars only for live valid Web Cards of a normal session, with real-path containment and size/format limits. Not cached in the folder-recall map. |
| Generation policy | `lib/response-policy.ts`, `examples/rich-responses/SKILL.md` | Explain composition and format choice; derive the component catalog from the live registry. |
| Prompt delivery | `lib/rich-prompt.ts`, `lib/rich-prompt-preference.ts`, `hooks/useRichResponses.ts`, `hooks/useAgentSession.ts`, `lib/rpc-manager.ts`, `lib/agent-session-wrapper.ts` | Browser-local opt-in sends a per-direct-prompt capability flag. The server wraps only that prompt in an AsyncLocalStorage binding and appends one section through Pi's `before_agent_start` options. |
| Trusted rendering | `components/ResponseFence.tsx`, `components/ResponseWidget.tsx`, `components/ResponseViews.tsx`, `components/ResponseInspector.tsx`, `components/response-context.ts`, CSS | Check the original fence span, render only registered validated views, own local state/actions and expose the inspection tools. |

The policy has no knowledge of a particular model. The catalog has no presentation prose. Both consume the same registry the browser resolves against, so an unavailable/removed extension disappears from both and a stale saved message falls back to code. Neither adds another LLM call.

## Why a small declarative runtime instead of HTML or JavaScript

A model can already write HTML text. Executing it would require granting a new capability, break the host's visual language and make history dependent on external code. A small data model permits richer composition while keeping the security boundary small:

- Every prop has a finite type: bounded text, finite numbers, allowlisted enum, registered node list or a small structured list. There is no arbitrary CSS, HTML, URL style, function name or event handler.
- Layout tokens (`gap`, `align`, `width`, `columns`, tones, typography size) cover alignment and grouping without allowing a generated dashboard language. Shared theme tokens keep all 13 themes and the chat width baseline working.
- Expressions are prefix arrays of named operators. Validation checks the whole tree and every branch type without executing DOM code. Evaluation checks numeric finiteness and complexity; `if`/`and`/`or` short circuit. There is no property path traversal beyond a declared state key, no constructor/prototype names and no dynamic code.
- A control must bind to a root state key with a matching initial value, options or numeric range/step. A click setter targets a validated existing key. The dispatcher resolves an event against the active visible branch, then reparses the tree with the next state; a rejected result is not committed. This prevents out-of-range data and invalid visibility transitions.
- Charts keep one common zero-based scale across series. The explorer extends the same chart with a local name search, descending/ascending value sort and switchable series. The chart never adds network/canvas/third-party code.

The trade-offs are deliberate: no arbitrary interactive 3D, no free-form custom widgets, no callbacks and no parameter values outside declared bounds. Use existing Mermaid/SVG for spatial diagrams and Markdown tables for long precise matrices. New built-in components require a real use case, trusted React code, tests and theme work.

## Interaction boundary

The widget runtime is a client-only state machine. It never calls a model itself.

1. **Local Action** — controls, chart series, explorer search/sort, tabs, expand/collapse, conditional rendering and derived values update local instance state in memory. Explicit controls call `onChange`; the dispatcher rejects changes that fail type, range, step, visibility or expression checks.
2. **Client Action** — a registered button action calls the host context: copy through the existing clipboard helper, insert through the existing composer handle, or open a validated link. The model cannot name arbitrary functions. `insert` refuses leading shell/command/mention prefixes so generated text cannot become a `!` command or `@` file mention. Links are HTTPS-only, display their host and use `noopener noreferrer`. Images display hostname and alt first; a separate user click loads an HTTPS image with `referrerPolicy="no-referrer"`. No image URL is fetched while merely rendering the reply.
3. **Agent Action** — `ask` has two steps. The first button press shows the exact literal text to send and Cancel/Send buttons; only a second explicit Send invokes the existing prompt handler, and never while a session is busy. It does not loop or auto-submit.
4. **Tool Action** — intentionally absent. Model-generated UI cannot run shell, file, MCP or extension tools. That would need an explicit capability and existing Pi permission/approval boundary; this release keeps the button schema open only to the three safe actions plus local state.

Defaults: widget state is local to the current page and the mounted interaction; the host stores a bounded recent map for restoring a widget across session switching and a streaming-to-saved remount. The map key includes session, request timestamp, original content block, fence offset and exact payload; explicit component IDs disambiguate repeated components. It does not use React row keys or transient entry-id aliases, so state survives a saved history remount. Reload starts from declared initial state. No component state is written to Pi's session JSONL or browser storage. A user can reset all declared state explicitly.

## Streaming and state

The existing Markdown block splitter already lets finished prose render while later text streams. `ResponseFence` keeps the stream's fast path and the final ReactMarkdown path aligned:

- Candidate opening lines are counted with actual character offsets in one assistant text block, including quoted openings. A parsed code node must match the opening span, a top-level column, and `parseFenceBlock` must confirm a closed fence. Raw HTML `<code class="language-pi-ui">` and unclosed fences do not qualify.
- A closing line at the live edge waits for its newline or reply completion. The pending marker is compact text (`pi-ui …`), not a spinner or layout placeholder. An interrupted/unclosed fence, malformed JSON or failed schema render stays code.
- Once valid and closed, the widget mounts with a deterministic key. Further prose during the stream keeps the same live widget mounted. At message end the existing `StreamingReply` subtree hands off to the saved row (the same remount every streamed message content already gets); the deterministic identity (session, request timestamp, fence offset, original block index and payload) restores the chosen state from the bounded recent map, so interaction is preserved without writing to the session. Grouped turn views preserve the original block index through `sourceContent`, so preceding thinking moving into process details does not rename a chart's state key.
- Each local update is bounded by the same schema/limits. Rendering failures are caught per widget by an error boundary with the original code as fallback; parsing/action failures are caught inside the widget and do not throw away siblings or the rest of the transcript. Existing scroll measurement and follow behavior remains responsible for layout; charts reserve fixed dimensions/values where possible and no animation is added.

The Playwright integration exercise covers pending-to-ready and saved handoff, state changes during and after streaming, provider messages in both OpenAI-compatible and Anthropic-compatible SSE, session switching, reload, malicious labels, theme accents, mobile widths and a detached reader's scroll offset. Deterministic local fixtures verify behavior; they do not claim model selection rates. The policy evaluation separate from browser rendering is in [evaluation.md](evaluation.md) and the work report under `test-results/rich-system/`.

## Extension lifecycle and trust

Third-party message components are declarations, not new unbundled renderers. A package is trusted and installed by the user, as any Pi extension; Pi registers its tool card through ADR 0008. Its static `.responses.json` sits next to that card inside the extension's folder. The server:

- resolves the current live session's `getWebCards()` (already filtered by installed/enabled/trusted/tool availability),
- waits for session state binding when the HTTP route reads it,
- applies realpath containment, regular-file and 16 KiB checks, and strict schema/template validation,
- rejects conflicting duplicate types and caps the session catalog at four,
- reads on demand: removing the sidecar or unloading the session removes the definition; history re-renders as code on the next runtime.

No browser-sent definition is trusted, no card JavaScript is loaded or evaluated by the response runtime, and no extension can run from generated data. A future trusted renderer API would need an isolated execution boundary and lifecycle review; this implementation does not pretend a template language is that boundary. Registry metadata keeps built-in examples and templates separate, so built-ins are always available and external templates cannot call them recursively or overlay their renderers.

## Prompt integration

`lib/rich-prompt-preference.ts` stores the browser-local boolean and notifies subscribers. `useAgentSession` adds `richResponses: 1` only to a direct user prompt when the switch is on and the composer is normal (not Chat only, side chat, subagent or queued follow-up). The server does not persist this as a setting; the request flag is the opt-in. `AgentSessionWrapper.runPrompt` checks the numeric flag, no queued behavior and no extension command, then enters a one-shot AsyncLocalStorage scope for that wrapper. The hidden inline extension handles only the matching `before_agent_start` user event, never installs a force prompt, and mutates a new prompt section, leaving the base prompt, AGENTS.md, user append prompt and other sections untouched. If the exact-prompt path is active it appends nothing. A missing/broken extension catalog leaves the prompt untouched. Pi records structured sections, so the existing System panel shows exactly what the model saw; a later request without the flag drops the section.

This gives a user-visible, provider-independent opt-in without rewriting answers. The small Token cost is the policy plus live catalog (~5 KB UTF-16 for built-ins, well below a typical answer budget); it is only paid when explicitly enabled. Extension definitions too large/verbose are filtered at the catalog boundary. The optional skill stays separate for explicit Pi use and is not a second prompt injection path.

## Security and resource limits

All payloads are treated as untrusted input: closed fence and literal source, strict version 1, exact schema, unique IDs, component allowlist, static extension field types, finite-number range, string length/control/bidi checks, node/depth/children/state/derived/expression budgets, URL scheme/host checks and action allowlist. Hidden branches are validated. Control events revalidate the entire affected transaction. Render errors are isolated per widget. The existing app's web authentication, file API allow-list, Pi tool authorization and project trust are unchanged and not bypassed.

The only added host reads are small sidecars next to cards already loaded for a live trusted session. The only added network access is optionally loading an HTTPS image after a visible user click, or opening an HTTPS link through the browser; the host never fetches generated URLs. Hostname checks are not a DNS sandbox; the consent gate and visible host are the boundary. No new dependency, service, endpoint for model output, background process or persistent store is introduced. The only routes changed are the existing plugin discovery route's explicit `responses=1` branch and the existing debug UI's local reader.

## Upstream split and validation

For review, the change should be proposed as separate commits/PRs sharing this vocabulary:

1. **Policy and opt-in** — pure registry/catalog/policy, browser switch, prompt plumbing and integration docs; no renderer changes beyond PR1.
2. **Interactive widgets** — expression interpreter, runtime dispatcher, trusted views/styles, composer/editor host bindings, selection/state semantics and streaming compatibility.
3. **Declaration ecosystem and tools** — extension sidecars/API/hook, inspector in Debug, component playground, examples and end-to-end evaluation dataset/report.

Each stage keeps the previous stage's tests passing. The deterministic tests (`node --experimental-strip-types --test`) cover pure protocol/expression/action boundaries, SSR markup, hook preference, server prompt synthesis with the real SDK, sidecar limits and removal, and the evaluation fixtures. Browser checks separately cover real DOM interactions, provider-independent SSE, history/state, mobile layouts and theme tokens against a clean upstream checkout with the same local dependencies. Known baseline test and lockfile limitations are recorded in the final work report; a clean CI run with the locked dependency tree remains required before merge.
