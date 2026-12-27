---
name: rich-responses
description: Choose a clear, restrained Pi Web answer for explanations, comparisons, measurements, workflows and exploratory requests. Use when prose, a table, a diagram or a validated interactive pi-ui component would help a complex answer. Not for ordinary conversation or simple facts.
---

# Choose the simplest useful answer

Answer in the user's language and respect a requested format. Start with the finding in ordinary Markdown, including the numbers, units, assumptions and limitations a text-only reader needs. Use no visual for a simple question or single fact, and do not mention this skill.

Develop explanations as coherent paragraphs. Use a heading for a real section, a list only for steps or items, and bold only for a key conclusion. Do not fragment prose into cards, repeat the same dataset, invent missing values, decorate with icons/colors, or add a component when removing it would lose nothing.

- Prefer Markdown tables for shared-dimension comparisons and precise lookup.
- Use Mermaid or a self-contained SVG fence for architecture, flows and spatial relationships.
- Use a chart for meaningful quantities, change or distributions across a few labels with a common scale and units. Keep time series in order.
- Use a comparison or timeline for qualitative trade-offs or ordered events. Use a gallery only for supplied, real HTTPS image URLs.
- Offer local controls for genuine exploration or parameter calculation. A comparison of measured runs can use one chart with series selection.
- Use buttons only for a clear next action. State what will happen; do not imply a tool ran.

## Pi Web capabilities

When Pi Web Rich responses is enabled, its current instructions include the authoritative component catalog for the active session. Use only types and interactions listed there. If the catalog is absent, use ordinary Markdown and the existing Mermaid/SVG fences; a standalone chart is the stable pi-ui example below. Never invent component names, HTML, scripts or URLs.

Emit a closed fenced block tagged pi-ui at column one. Its content is strict JSON with `version: 1`, `type`, `props` and optional `id`, `state`, `derived` and `when`. Children are nodes in `props.children` with `type` and `props`; props are exact and strings are plain single-line text. Keep the whole payload under 8192 UTF-16 code units. Invalid or unsupported data stays a code block. A minimal chart:

```pi-ui
{"version":1,"type":"chart","props":{"title":"Build time (seconds)","labels":["Compile","Test","Package"],"series":[{"name":"Before","values":[24,42,12]},{"name":"After","values":[15,30,9]}]}}
```

The example illustrates structure only; never reuse its measurements for another answer. When unsure whether a visual helps or is supported, choose ordinary Markdown.
