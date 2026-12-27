# Rich responses integration

This PR connects the browser-local opt-in to Pi's prompt pipeline. The response policy and component catalog live in `lib/response-policy.ts` (`buildResponsePrompt(extensions?)`); this layer does not send policy text or response definitions from the browser.

## Browser switch

- Settings › General › Chat shows **Rich responses**. The switch uses the existing General settings row and `ConfigSwitch` styles, so it follows the active theme, typography, density and i18n.
- The choice is browser-local under `pi-web:rich-responses`, defaulting to off. `lib/rich-prompt-preference.ts` stores `"true"`/`"false"`, accepts `"1"` as on when reading older/manual values, announces changes to mounted consumers, follows `storage` events from other tabs, and keeps an in-memory choice when storage is blocked. Server rendering always sees off.
- `richResponsesEnabled(): boolean` is exported from `lib/rich-prompt-preference.ts` for the debugger and other callers. `hooks/useRichResponses.ts` wraps the same store with `useSyncExternalStore`.
- The preference never reaches the server as a setting. The server only trusts the per-command `richResponses: 1` capability flag.

## Sending the capability flag

`hooks/useAgentSession.ts` adds `richResponses: 1` to a direct `prompt` command only when:

- the browser switch is on at send time;
- the composer is a normal session: not Chat only (`toolPreset === "none"`), not a side chat and not a subagent;
- it is the normal direct send path (both a new composer's first prompt and an existing session's prompt). Queued steer/follow-up sends (`streamingBehavior`) never carry the flag.

The flag is omitted on every send when the switch is off or unsupported, so other clients, other tabs and later sends share no state on the server.

## Server synthesis

`lib/rpc-manager.ts` registers a hidden inline extension, `pi-web-rich-responses`, only on normal web sessions. Chat only, side chats, subagents and sessions with an exact prompt never load it. Its extension binding reads live response declarations from the session's own UI host: `wrapper.ui.getResponseExtensions()` (`lib/extension-ui-host.ts`, owned by the response-extension PR). The binding is lazy: declarations are read when a run is prepared, not when the extension loads.

`lib/rich-prompt.ts` owns the inline extension and a per-prompt `AsyncLocalStorage` scope. In `AgentSessionWrapper.runPrompt()` (`lib/agent-session-wrapper.ts`) the SDK prompt call is wrapped in that scope only when all of these hold:

- the session was configured with a normal rich-response binding and is not Chat only, a side chat, or an exact-prompt wrapper;
- `command.richResponses === 1` (strict numeric flag; truthy strings/objects are ignored);
- there is no `streamingBehavior` (a steer/follow-up is a queued prompt, not a new direct run);
- the prompt is not an extension command (`extensionCommandForPrompt()`).

The scope carries the binding identity and a one-shot `used` flag. `before_agent_start` runs inside the SDK prompt call's async chain, so it sees the scope only for the current command and wrapper. It appends only for `event.messageType === "user"`; custom/background runs, other sessions, another client's prompts, and later runs that might inherit the async context (already `used`) are ignored. A compaction-parked prompt is delivered later outside the scope, so a queued flush does not acquire the capability. An extension command's own `sendUserMessage()` also runs without a rich scope.

## Prompt append and visibility

When active, the extension uses Pi's documented mutable `before_agent_start` prompt options and adds a separate XML section:

```text
event.systemPromptOptions.sections.rich_responses = buildResponsePrompt(extensions)
```

It does not return `systemPrompt` and does not set `forceSystemPrompt`, and it leaves `appendSystemPrompt`, existing sections and the rest of the prompt untouched. If an exact/forced prompt is already present, it appends nothing. The extension catches catalog-read/build failures and leaves the prompt alone.

Pi diffs and persists the structured sections in transcript system messages, so the actual prompt the model saw is visible through the existing System panel (`get_state.systemPrompt`) without a new endpoint. A following request without the flag receives a fresh options object without `rich_responses`; Pi's section diff persists the removal, so the next prompt and `get_state.systemPrompt` no longer show it.

The tested Pi SDK 1.11 exposes `event.messageType`, `event.systemPromptOptions.sections` and the transcript section diff through the public `before_agent_start` API; no SDK internals or version-specific fields are used. The lockfile's 1.12 version still needs a clean locked CI check before merge.

## Contracts with other rich-response PRs

- `lib/response-policy.ts` exports `buildResponsePrompt(extensions?: readonly ResponseExtension[]): string`. Integration imports `ResponseExtension` only as a type from `lib/response-extension.ts` and passes the live list from the extension host.
- `lib/extension-ui-host.ts` exposes `getResponseExtensions(): ResponseExtension[]`; `lib/rpc-manager.ts` reads it through the session's `wrapper.ui`. Browser code never sends definitions or templates.
- The response-policy/catalog contents and response-declaration discovery remain owned by their own modules; this integration only adds the section when the flag and environment allow it.

## Tests

- `lib/rich-prompt-preference.test.mjs`: default off/server/hydration, persistence, notifications, cross-tab storage and clear, blocked storage and debugger-readable `richResponsesEnabled()`.
- `lib/rich-prompt.test.mjs`: section append without override, existing prompt preservation, lazy extension reads, one-shot and binding isolation, custom-run exclusion, exact-prompt guard, catalog failure safety.
- `hooks/rich-responses.test.mjs`: default/off sends, normal enabled sends, fresh composer first prompt, later off, Chat only / side / subagent exclusion, queued steer/follow-up exclusion.
- `lib/rich-prompt.integration.test.mjs`: real SDK sessions through `startRpcSession()`, provider-visible system prompt synthesis, live `getResponseExtensions()` wiring, System panel (`get_state.systemPrompt` + `splitSystemPrompt()`) visibility and removal, extension-command and queued exclusion, concurrent normal-session isolation, and Chat only / side / subagent exclusion.
