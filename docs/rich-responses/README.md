# Rich responses in Pi Web

Ordinary Markdown remains the default and complete representation. Pi Web can also draw a validated `pi-ui` fence from an assistant reply as theme-native charts, layouts, semantic views and local controls. The assistant's original text, copy action, other Markdown clients and JSONL session file stay unchanged.

![Settings › General › Chat: Rich responses](screenshots/settings-opt-in.png)

| Interactive calculator | Data explorer |
| --- | --- |
| ![Cost calculator updated locally](screenshots/interactive-cost-calculator.png) | ![Explorer with local filter, sort and tabs](screenshots/data-explorer-tabs.png) |

| Technical article with Mermaid | Timeline in a long explanation |
| --- | --- |
| ![Article with a Mermaid flow diagram](screenshots/technical-article-mermaid.png) | ![Article with a timeline embedded after prose](screenshots/technical-article-timeline.png) |

| Dark mobile calculator | Component playground in Debug |
| --- | --- |
| ![Dark theme at 390px](screenshots/mobile-dark-calculator.png) | ![Debug playground with theme and width controls](screenshots/debug-playground.png) |

## Turn it on

Open **Settings › General › Chat** and enable **Rich responses**. It is off by default and is a browser-local choice (`pi-web:rich-responses`), never a server setting. With it on, a normal web session adds one appended section to the **current direct user request**: a short composition policy and the component catalog generated from the renderers active in that session. Inspect the actual text in the existing **System** panel. One prompt can use a different model or provider; no extra model call rewrites an answer.

The switch adds nothing to Chat only sessions, side chats, subagents, extension commands, queued steer/follow-ups, other tabs' requests or prompts sent after turning it off. The renderer still draws an already saved, explicit valid fence when the switch is off, so history and other clients can stand alone. The optional Pi skill in [examples/rich-responses](../../examples/rich-responses/SKILL.md) is separate from this switch and remains valid without automatic discovery. See [prompt integration](integration.md) for the delivery path.

## How an answer is chosen

The policy guides organization rather than a task: answer the question first in natural prose, use depth appropriate to the question, continue arguments and caveats, and bold only conclusions. Choose the simplest form that helps: prose for explanations, a Markdown table for shared-dimension comparisons, existing Mermaid or SVG fences for flows and spatial relationships, a chart for quantities and trends, a comparison for trade-offs, a timeline for ordered events, a gallery for real supplied images, controls for useful exploration and actions for an explicit next step. Do not repeat a dataset, invent values, wrap prose in cards, add decoration, or use a widget when removing it costs nothing. `lib/response-policy.ts` owns this policy. `componentCatalog()` lists the registered types, props, interactions, limits and examples; neither is a static list disconnected from the renderer.

## Protocol v1

A complete fenced block tagged `pi-ui` at column one in assistant text opts into rendering. Start with three backticks followed by `pi-ui`, use strict JSON, close with three backticks on their own line (tilde fences, longer markers and CRLF are also accepted). Put blank lines around sibling prose for clean streaming. The fence belongs in one text block, at most four candidate openings are considered per block.

```pi-ui
{
  "version": 1,
  "type": "column",
  "state": { "units": 5 },
  "derived": { "cost": ["mul", { "ref": "units" }, 2] },
  "props": {
    "children": [
      { "id": "units", "type": "number", "props": { "label": "Units", "bind": "units", "min": 0, "max": 100, "step": 1 } },
      { "id": "cost", "type": "metric", "props": { "label": "Cost", "value": { "ref": "cost" }, "unit": "USD" } }
    ]
  }
}
```

The example above is a fixture, shown indented in this document only; a live fence starts at column one without indentation.

- **Root** has exactly `version: 1`, `type`, `props`, and optionally unique ASCII `id`, `state`, `derived` and `when`. A child node has `type`, `props` and optionally `id` and `when`. IDs are unique in the tree; a node without one uses its structural path.
- **Props** are checked against the named definition. Unknown, missing required or extra fields reject the whole widget. All text is rendered as escaped text, never HTML. Strings are single-line, nonempty and length-bounded; control characters, unpaired surrogates and bidi embeddings/overrides/isolates are rejected.
- **Data views** include `chart` and `explorer` (`title`, 2–24 unique `labels`, 1–4 uniquely named `series` with one finite value per label in a shared unit), `metric`, `progress`, `comparison`, `timeline`, gated `image` and `gallery`.
- **Layouts and text** include `box`, `row`, `column`, `grid`, `card` (constrained `gap`, `align`, `width`, `columns`), `text`, `heading`, `divider` and semantic `icon`.
- **Controls** are native React/DOM controls bound by `bind` to a root state key: `slider` and `number` require `min`, `max` and `step`; `checkbox` and `expand` take booleans; `input` takes bounded text; `radio`, `select` and `tabs` take `options` (one tab child per option). The host validates bounds, step, option membership and state type. `tabs` renders only its active child; `expand` hides its children until opened.
- **Conditions and calculations** use `state` (at most 24 scalars), ordered `derived` values (at most 12 total with state) and `when` booleans. Expressions are literals, `{"ref":"stateKey"}` or prefix arrays: `add`, `sub`, `mul`, `div`, `min`, `max`, `sum`, `eq`, `lt`, `lte`, `gt`, `gte`, `and`, `or`, `not`, `if`, `format` and `contains`. Numeric outputs are accepted by `metric.value`, `progress.value` and chart series; string outputs by `metric.value`. There is no `eval`, `Function`, arbitrary JavaScript, DOM access, prototype access or unbounded aggregation. See [expression rules](expressions.md).
- **Buttons** carry one explicit `action`: `set` a declared state key, `reset` all local state, `copy` literal text, `insert` text into the composer, `ask` to send a new direct message after a second confirmation, or `link` to an HTTPS URL. Button labels and link destinations are visible; links show the host next to the text. There are no filesystem, shell or tool actions in this release: the existing Pi authorization and Tool Runtime do not expose a safe generated-action path. A Tool Action remains a future extension point, not a bypass. See [views](views.md) and [expressions](expressions.md).

### Limits

| Item | Bound |
| --- | --- |
| Payload inside fence | 8,192 UTF-16 code units |
| Tree | 48 nodes, depth 6, 16 children per parent; limits apply to hidden branches too |
| Chart / explorer | 24 labels, 4 series, finite numbers with magnitude at most 10¹² |
| State / derived | 24 scalar keys total, 12 derived keys |
| Expressions | 64 nodes, depth 8, numeric intermediate results stay finite and within ±10¹² |
| Titles and labels | title/text 100/512, chart labels 48, series names 32, option strings 48 |
| Images | 2–8 gallery entries, HTTPS only |
| Registered extension types | 4 per session |

The runtime revalidates a full state transaction after each control or button event. If a division by zero, out-of-range value or invalid state occurs, the previous valid view remains and an inline failure message appears. Unknown versions, types or fields, malformed JSON, renderer failures and truncated fences show the original code block; nothing executes from untrusted data.

## Local interaction and history

All control, series, filter, sort, tab, expand, calculation and button state runs on the client. Changing a control can update metrics, derived chart series and conditional nodes in the same render without a model request. State is remembered only for recent timestamped charts and widgets in current page memory, keyed by the session, request timestamp, original content-block index, fence offset and validated payload. A grouped answer keeps the original block position of its text even when earlier thinking moves into process details. Different sessions, messages and instances do not share state. Reload starts from the declared initial state and first series; an explicit reset restores that state. Nothing is written to `localStorage` or the Pi session file by a component. See [streaming and state](design.md#streaming-and-state) and [views](views.md).

## Extension declarations

Trusted, installed Pi extensions can contribute component definitions without shipping a new renderer. A Web Card module may have a static `<entry>.responses.json` sidecar inside the extension's own folder, such as the `ext.ask_user.summary` example beside [the ask-user card](../../examples/pi-ask-user/web/ask-user.ts.responses.json). The live normal session reads at most 16 KiB, validates every field and template node, caps four declarations and includes them in the same catalog sent to the model. A declaration is static JSON interpreted by the trusted built-in views; it cannot include actions, expressions, URLs, handlers or code. Duplicate/conflicting declarations are rejected. Removing the card sidecar, disabling the package, losing trust or closing the session removes that capability from the model and turns its historical widgets back into code. Installed extension code is never loaded because a model generated a message. See [extension rules and lifecycle](extensions.md).

## Inspector and component playground

Open the top-bar **Debug** panel, then expand **Rich responses**. It is closed by default and reads only the mounted page's bounded in-memory snapshot when opened: the last few visible assistant texts, the active registry, and local interaction events. It does not add a server endpoint, prompt, model request or session field. The playground accepts pasted JSON or prose containing fenced replies, lists current examples from the live registry, shows parse errors or a pending marker, renders valid nodes in the same trusted views, displays parsed tree/state, events and the exact policy/catalog text, and can switch dark/light/accent themes and preview widths (320, 390, 680 or full). Preview mode makes host actions inert: nothing is copied, inserted, sent or opened. See [component documentation and debugging](visual-playground.md) for controls and examples.

## Related documents

- [Design and upstream fit](design.md)
- [Prompt switch and integration](integration.md)
- [Expression grammar](expressions.md)
- [View and interaction reference](views.md)
- [Extension declarations](extensions.md)
- [Evaluation scenarios, real-model findings and judgment](evaluation.md)
- [Component playground and inspector](visual-playground.md)
