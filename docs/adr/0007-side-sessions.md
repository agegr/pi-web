# 0007 — A side chat is a normal session that runs fewer of the parent's tools, hidden in its parent's family

## Status

Accepted. Implemented, except the two follow-ups at the end. Decision 3's tool
policy, and 4 and 5 with it, were revised in place after implementation: the
narrowed allow-list made providers that fold tool changes into the head drop
the parent's cache from token one (see the notes in those decisions).

## Context

Codex's `/side` forks the current chat for a detour: its history stays available
to the model, a hidden boundary says that history is not the current task, and
nesting is refused. Pi Web needs the same during a long run, without steering the
task or losing the parent's context.

- One session file has one live wrapper and one leaf, so a side chat beside a
  running parent cannot be a branch of the same file.
- `createBranchedSession()` already copies a branch to a new file, mid-run safe
  and wrapper-free: that is the sidebar's Fork.
- pi records the system prompt and tools in the transcript and sends later changes
  as appended updates to models that support them, so changing tools after a fork
  does not have to change the cached prefix.

## Decision

1. **Storage: the sidebar's Fork.** `createSideSession()` and `forkSessionBranch()`
   share one copy (`lib/session-fork.ts`) and one route
   (`POST /api/sessions/[id]/fork`, `{ side: true }`). The copy carries one
   `pi-web:side` custom entry (`version`, `parentSessionId`, `createdAt`) directly
   after the header, where the list's bounded head read finds it, with the first
   copied entry chained under it, and ends on a hidden boundary message.

2. **Relation: `{ kind: "side"; parentSessionId }`, hidden like a subagent.** Hidden
   kinds fold into the parent's family: no sidebar row, counted in the Agents badge,
   following the family's pin and archive, deleted with the parent. It shares the
   family fold with subagents and nothing else: a subagent is a model-dispatched run
   with a run state machine, a side chat is a session the user drives.

3. **Policy: the parent's tools in the request, the parent's read-mostly tools
   in execution.** A side chat starts through the normal path of
   `startRpcSession()`, or the Chat-only path for a Chat-only parent. Only tools
   change. *Revised after implementation:* the tools its request **names** are the
   loadout pi recorded on the branch, the pin only when none was recorded
   (`sideRequestToolNames()`), unchanged, so the request matches what the parent
   sent and the parent's prompt cache is reused. The tools it may **run** are the
   parent's, a pin first, cut down to `SIDE_TOOLS` (`read`, `bash`, `powershell`,
   `grep`, `find`, `ls`; `sideExecutableToolNames()`), enforced at call time by a
   per-session policy extension (`lib/side-tool-policy.ts`) that blocks every
   other call, nested ones included, with an error result naming what runs: blocking
   at execution instead of unregistering is what keeps the prefix identical — an
   allow-list would make pi record a tool delta, and on a provider that folds the
   delta into the head, the side chat's first turn would re-prefill the whole
   inherited history instead of hitting the parent's cache. So a side chat never
   runs more than its parent: a Read-only parent stays without a shell, a
   Chat-only one without any tool — but its request names more than it can run,
   and the boundary message (decision 4) says which run. A parent reads its pin
   from the whole file, so the copy of one branch gets the pin written again, or
   going back behind a pin would widen the tools. Extensions, skills and context
   files stay loaded, so extension and subagent tools register and are named
   (and blocked). Of pi-web's built-ins only `codemode` is created, in the
   parent's place: its `prepareLoadout` hook shapes a Code mode parent's
   requests (under `codemode.mode: "only"` it hides the direct tools'
   declarations from every request), and it runs when the parent's loadout has
   it, since its scripts call tools through pi's pipeline and the policy blocks
   their calls as it blocks direct ones. `tool-search` and `mcp` are not
   created, so a parent whose loadout includes `tool_search` or MCP tools still
   sends their removal in the side chat. There is no snapshot:
   reopening reads the same answer from the transcript, and metadata that does not
   parse is refused rather than reopened with the parent's tools.

4. **Boundary: a hidden message, the prompt untouched.** A fork can end on a prompt
   nobody answered, so the model must be told where the side chat starts, and it must
   be told at that place. A system prompt addendum cannot do it: on models without
   mid-conversation updates it folds into the head, with nothing marking the place. So
   the copy ends on a `custom_message` with `display: false`, which pi sends as a user
   turn on every provider, worded as a note from the app, naming the tools the
   side chat runs (`sideBoundaryText()`), since the request's tool list also
   includes the parent's. This is Codex's boundary. The prompt stays the
   parent's, and a Chat-only side chat keeps its exact prompt. (The original
   wording let pi update the tool and rule sections to the narrowed tools; the
   revision removed that difference, which is what broke the cache on folding
   providers.)

5. **Cache.** *Revised with decision 3.* For a parent whose loadout is built-in
   and extension tools, the request's `tools`, `system` and history stay byte-identical to
   the parent's on every provider, and the change is one appended message: the
   side chat's first turn reuses the parent's cached prefix instead of
   re-prefilling. The original design (an allow-list to the cut-down tools) made
   pi record a removal delta and a prompt section update, which models without
   mid-conversation updates fold into the head (`tools` and `system` both
   change) — the side chat's own turns cached afterwards, but the first one paid
   the whole inherited history. Until `codemode` was created in side chats
   too, a parent under `codemode.mode: "only"` missed on every provider: the
   side chat declared the tools codemode had hidden, in the head message itself.
   Remaining gap: a parent with `tool_search` or MCP tools active still loses
   those in the side chat (`tool-search` and `mcp` are not created there), so on
   folding providers the head
   differs by exactly those removals; on models with native mid-conversation
   updates (Claude Opus 4.8, 5, 5.5, Sonnet 5.5, Haiku 5.5, Fable; GPT-5.4 and later
   add their tools the same way) the removal is one appended update and the head
   stays. OpenAI's `prompt_cache_key` follows the session id, so it differs from
   the parent's.

6. **Surface: the same as a subagent's.** `/side [prompt]` is a client-side built-in
   available while streaming, so nothing reaches the running model. The selected-text
   popover's "Ask in side chat" is the same thing with a quote, and replaces its "Ask
   in new chat": two ways to ask something aside were one too many. The composer's
   Side chat button during a run and New side chat on the main agent's switcher row
   are the same again. All open a right-panel tab: `SessionChatPanel`, a `ChatWindow` for that session, which subagent
   tabs use too. It rewrites no URL, and global shortcuts stay with the main chat. In
   the Agents switcher a row opens the side chat in the main chat, as a subagent's
   does, its button toggles the tab, and its Delete removes that one side chat after the
   sidebar's confirmation (a run stops; a main chat showing it goes back to the parent). That is only
   a place to look at it: it stays hidden with the same tools, and promoting it is
   another matter. One session has one chat: opening it in the main chat closes its tab.

   The boundary message draws a line in the chat, since the two histories look alike. The first prompt names the side chat, so rows and tabs tell them apart
   without a model call. Side chats are quiet like subagent runs. Search reads only
   what they added after the boundary, since the rest copies their parent's text, and a hit opens
   the parent with the side chat's tab (#1638). Usage counts only entries newer than
   `createdAt`, or the parent's would count again.

7. **Refusals.** `not_found`, `unsaved`, `empty`, `subagent`, `side` (no nesting). A
   side chat cannot be forked: the copy would be read as one.

## Consequences

- Every `/side` copies the parent's branch, whatever its size. A side chat can be
  deleted on its own from the Agents switcher, or with its parent.
- Extensions' `session_start` and other handlers run in a side chat too, as they do
  in any session. That is what keeps its prompt and models the parent's.
- The Tools panel of a side chat shows the parent's loadout, including the tools
  the policy extension blocks; the block result names what runs.
- Viewing a subagent in its tab now opens its event stream, which can start a wrapper
  for a finished run, as opening it in the main chat always could.

## Follow-ups

- Send a side chat's reply back to the parent as a user-triggered custom message.
- Promote a side chat to a visible fork by rewriting its metadata entry out.
- Do not persist a side chat that never received a message: a promptless `/side`
  currently copies the parent before anyone types in it.
