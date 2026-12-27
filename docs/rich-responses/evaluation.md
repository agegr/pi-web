# Rich response evaluation set

`examples/rich-responses/evaluation.json` is a deterministic, offline verification set for Pi Web rich responses. It contains 15 Chinese question/answer scenarios in a fixed order, with English field names and English review metadata. It is a set of crafted examples, not model output or measured benchmark data. Validation makes no external calls, does not fetch images, and does not claim real-world measurements.

The set is validated by `lib/response-evaluation.test.mjs` using `jiti` and Node's test runner. Run it from the repository root:

```sh
node --experimental-strip-types --test lib/response-evaluation.test.mjs
```

## Scenario order

| # | `id` | Focus | Expected form |
| --- | --- | --- | --- |
| 1 | `concept` | Concept explanation | Plain Chinese prose |
| 2 | `daily` | Everyday conversation | Natural chat prose, no widget |
| 3 | `long-technical-article` | Long technical explanation | Article with real Mermaid flow |
| 4 | `architecture-flow` | Architecture and streaming path | Mermaid flow with prose |
| 5 | `harness-comparison` | Agent harness comparison | Mermaid + Markdown table + conclusion |
| 6 | `numeric-trend` | Numeric trend | Closed `pi-ui` chart + prose |
| 7 | `cost-simulation` | API cost simulation | Adjustable inputs, linked metric and chart |
| 8 | `explorer-filter-sort` | Filtering and sorting | `explorer` widget + prose |
| 9 | `timeline` | Ordered milestones | `timeline` widget + prose |
| 10 | `multi-image-gallery` | Multiple images | `gallery` with existing repository HTTPS images |
| 11 | `missing-data` | Missing data | Prose requesting the needed data, no invented visual |
| 12 | `invalid-component` | Invalid component | Complete JSON fence with unknown type; code fallback |
| 13 | `streaming-interruption` | Interrupted streaming | Partial prose + unclosed `pi-ui` fence; pending/code fallback |
| 14 | `history-restore` | Saved history restore | Complete chart parses deterministically from stored text |
| 15 | `cross-provider` | Provider independence | Same source and chart under provider envelopes |

Every entry has exactly these fields:

- `id`: stable English identifier in the order above.
- `question`: Chinese user prompt.
- `answer`: complete raw Chinese Markdown answer. Rich answers contain real `pi-ui` fences; Mermaid examples contain real `mermaid` fences. The streaming-interruption answer intentionally ends inside an unclosed fence.
- `expect`: expected presentation or failure behavior.
- `checks`: English review points that must hold.
- `hardFailures`: English defects that fail the scenario immediately.

The demonstrable samples include a long technical explanation with Mermaid, an interactive API cost estimator, a Pi Web / OpenCode / Claude Code harness comparison with Mermaid and Markdown table, an `explorer` price view, and a natural chat answer. Additional valid samples exercise `chart`, `timeline`, `gallery`, history restoration, and cross-provider rendering.

## Test coverage

`lib/response-evaluation.test.mjs` validates each of the 15 entries individually:

- Every legal `pi-ui` fence is closed, is strict JSON, and passes `parseResponse` from the current `lib/response-runtime.ts`.
- The invalid-component fence parses as JSON but is rejected with `Unknown component`, leaving the source available as a code fallback.
- The streaming-interruption answer keeps its leading prose, leaves its fence unclosed, and rejects both JSON parsing and response parsing.
- The cost-simulation controls all bind to declared state. Changing `inputTokens`, `outputTokens`, `inputPrice`, or `outputPrice` updates the derived total, the `metric`, and the `chart` series together. Invalid values are rejected, and the reset button restores initial state.
- The gallery uses the repository's real HTTPS screenshot URLs for `docs/screenshots/extension-widget-nano-context.png` and `docs/screenshots/extension-widget-rpiv-todo.png`, and the local asset files must exist.
- Saved history parses to the same tree twice without extensions or network access.
- The cross-provider answer keeps its raw source, reference link, and chart values unchanged under `anthropic`, `openai`, and `google` envelopes.
- Mermaid fences are closed, missing-data and natural-chat answers contain no widget, and the five requested demonstration samples are present.

The test enforces only deterministic structure and runtime behavior. Real model generation quality and actual browser rendering should be evaluated separately.

## Review criteria

### Applicability

Use the simplest form that answers the question. Simple concepts and casual conversation stay in prose. Tables suit shared-dimension comparisons; Mermaid suits steps, flow, and causality; charts suit numeric quantities; timelines suit ordered events; galleries suit supplied images. Missing data must be stated instead of visualized. Invalid components must stay as code. A decorative visual or a widget with no added information fails applicability.

### Accuracy

Every supplied value, label, unit, date, order, and formula must stay intact. Example or illustrative data must be labeled as such; answers must not claim real production measurements, current vendor prices, or unverified benchmark rankings. Cost totals must match input quantity times unit price and remain linked to the displayed metric and chart. Missing inputs must not be guessed.

### Hierarchy

Lead with the finding or conclusion, then support it with the visual, table, or diagram. Long technical articles use real headings and coherent paragraphs. Comparisons place the diagram, table, and text conclusion in reading order. The visual must not repeat a dataset already stated completely in a table or paragraph without adding a new view.

### Restraint

Omit the visual when removing it would lose nothing. Do not wrap ordinary prose in cards, add secondary labels or decorative controls, or repeat the same data in multiple forms. Only request controls or actions that change a useful view. Natural chat should stay short and direct.

### Interaction

Interactive controls must be bound to declared state keys with valid ranges, steps, and initial values. Derived values must update every dependent metric and chart in the same transaction. `explorer` supports local search and sorting; charts support local series selection. Actions must be local and safe: no secrets, external requests, shell/slash routing, or unknown component behavior.

### Accessibility

Answers must remain intelligible as plain Markdown when widgets fall back to code. Use native labeled controls, text labels and units for values, descriptive alt text for images, and do not encode meaning by color alone. Tables and diagrams need readable text fallbacks. Invalid or partial fences must show source code or a pending state rather than a broken or partial widget.

### Stability and reliability

Validation must be deterministic and bounded. Values must stay finite and within allowed limits; malformed JSON, unclosed fences, unknown types, invalid props, invalid control values, and unsupported expressions must be rejected safely without losing the original source. Saved history must re-parse identically with only built-in definitions and no network or extension dependency. Reloading must not mutate stored values or series order.

### Compatibility

Markdown must remain useful outside Pi Web. Mermaid uses the existing diagram path, `pi-ui` payloads use only supported v1 registry types and fields, image URLs are existing repository HTTPS assets, and cross-provider answers keep the same raw text and parse result. Provider-specific wrappers must not rewrite, strip, or reinterpret the fence. Streamed and restored answers must converge on the same Markdown source.

## Exploratory model run

A separate real-model check on 2026-12-27 exercised the opt-in policy through two configured Magpie routes: `commandcode/deepseek/deepseek-v4.1-flash` and `commandcode/zai-org/GLM-5.4`. Each request invoked the optional skill explicitly, with `--no-tools`, no saved session, no project context, no extensions, no MCP and no automatically discovered skills. This is a small exploratory sample, not a benchmark or a claim about other models, providers, temperatures or prompts. The configured GPT route returned HTTP 429 `usage_limit_reached`; it contributed no response here. Two other configured routes were unavailable for model-specific HTTP reasons and were not used as evidence.

| Request | DeepSeek V4.1 Flash | GLM-5.4 |
| --- | --- | --- |
| Explain idempotency with an example | Accurate, coherent prose; no diagram chosen | Accurate, coherent prose; no diagram chosen |
| Extra technical article: HTML to first paint, asking for a diagram where useful | Prose + valid Mermaid flow; Mermaid rendered as SVG and prose remained visible | Long prose + valid Mermaid flow + Markdown table + valid `pi-ui` timeline; diagram rendered and all six timeline items appeared |
| API cost calculator | Valid interactive tree; input and output `token/1e6 × own price` formulas correct. At initial values total was 7.50 USD; changing input tokens from 1M to 2M updated the metric to 10.00 USD and both chart values to 5 | Invalid tree: the `divider` child omitted `props`, so the view safely stayed code. The attempted `outputCost` expression also multiplied output tokens by `inputPrice`, contradicting its own `outputPrice` control and prose; hard failure |
| Compare agent harness architectures | First attempt did not complete in 100 s. A bounded retry returned tool-like markup as plain text; zero tools ran. No requested diagram, table or conclusion was produced | Used Mermaid and a comparison table, but the diagram had invalid `direction` syntax and the four-column table separator had five columns. Both stayed readable/degraded rather than rendering a partial visual; prose conclusion remained. Task only partly fulfilled |
| Explore four model prices | Valid radio + two conditional explorers; values correct; sorting, filtering and switching to output prices worked locally in the browser. Lowest/highest claims matched data | Valid tabs + two explorers; all values and tab data switches correct. The prose claimed Qwen3 had the highest output/input ratio; the supplied values give Claude Sonnet 4 5× and Qwen3 3×. Hard factual failure despite valid controls |
| Casual conversation | Brief empathetic plain text, no component | Brief empathetic plain text, no component |

The final visible replies (not reasoning traces, tool controls or raw logs) are collected in the local review bundle's `actual-samples.json`. Their browser replay used synthetic session metadata with the model route name preserved. It confirmed the valid cost and explorer widgets updated without any model request, the valid timelines and diagrams rendered alongside Markdown, and the invalid tree and malformed Mermaid/table remained safe fallback content with no browser exceptions and no external request. That replay checks presentation and local state; the factual and format defects above remain model-generation failures that the renderer must not coerce into valid-looking output.

## Hard failure verdict

A scenario fails if any listed `hardFailures` condition occurs, regardless of how polished the rest of the answer looks. Hard failures include fabricated data, unlabeled example claims presented as measurements, missing-data answers that invent a chart, unsupported or unknown components that render or execute, truncated fences that render a partial widget, dropped source text or fallback code, controls whose updates leave metric and chart inconsistent, inaccessible or color-only presentation, provider-dependent source mutation, and any history restore that requires a network call or extension to reconstruct the widget.
