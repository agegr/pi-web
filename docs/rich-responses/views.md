# Response views: layout, semantics and controls

`components/ResponseViews.tsx` is the trusted view layer for `pi-ui` response blocks. The shared registry validates and bounds every value before calling it; the views treat props as final scalars, escape all strings as text and never evaluate HTML, CSS, scripts or handlers from data. Charts, status expressions and buttons are composed by the registry/host outside this module.

The matching stylesheet is `app/response-views.css`; the app imports it globally. It uses Pi Web's theme tokens, logical properties for RTL, responsive grid/row rules, coarse-pointer targets and reduced-motion handling. No view fetches a resource on its own, stores state or reads browser storage. The image preview loads its `<img>` only after a user click.

## API

```ts
export function ResponseView({
  type,
  props,
  children,
  value,
  onChange,
}: {
  type: string;
  props: Record<string, unknown>;
  children: ReactNode[];
  value?: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}): ReactNode;
```

`RESPONSE_VIEW_TYPES` exports the supported type names as a readonly tuple. Unsupported types (including `button` and `chart`, which the host handles elsewhere) return `null`.

## Supported view types

### Layouts

All layout types accept `title?: string`, `gap?: "sm" | "md" | "lg"`, `align?: "start" | "center" | "end"`, and `width?: "auto" | "full"`. `grid` additionally accepts `columns?: 2 | 3 | 4` (default `2`). Unknown enum values fall back to the defaults. A title renders as a real `h3`; with a title the root is a `section`, otherwise a `div`.

| Type | Rendering |
| --- | --- |
| `box` | Vertical group container |
| `row` | Wrapping horizontal flex row |
| `column` | Vertical flex column |
| `grid` | Responsive CSS grid with 2–4 columns |
| `card` | Theme-bordered, subtly filled container with optional title |

Layout rules target direct `.response-layout-items` children only, so gap, alignment, columns and mobile rules never leak into a nested layout. Grids drop to two columns at ≤640px (3–4 column grids) and one column at ≤420px; row children take full width at ≤420px.

### Content and semantics

| Type | Props | Rendering |
| --- | --- | --- |
| `divider` | `{}` | Themed `hr` |
| `text` | `{ text, tone?, size? }` | `p` with `dir="auto"`, tone and size classes |
| `heading` | `{ text, tone?, size? }` | `h3` with `dir="auto"`, tone and size classes |
| `icon` | `{ name: "check" \| "info" \| "clock" \| "warning", label }` | Inline SVG, `role="img"` with `aria-label`/`title` equal to `label`; the glyph is `aria-hidden` |
| `metric` | `{ label, value: number \| string, unit?, tone? }` | `dl` with `dt` label and tabular `dd` value/unit |
| `progress` | `{ label, value, max }` | Visible label/percentage plus native `<progress>` labelled via `aria-labelledby`; `value` is clamped to `0…max` and non-positive `max` falls back to `1` |
| `timeline` | `{ items: [{ date, title, detail? }] }` | Ordered `ol`/`li` list with a themed logical-start rail and dots |
| `comparison` | `{ items: [{ title, detail }] }` | Responsive `dl` comparison grid with logical-start rules |

Tone values are `"default" | "muted" | "success" | "warning" | "danger"`; text sizes are `"sm" | "md" | "lg"`. All strings render escaped as text. The content styles are scoped strongly enough to sit inside `.markdown-body` without inheriting Markdown's heading, paragraph, list, `hr` or `img` defaults.

### Media

| Type | Props | Rendering |
| --- | --- | --- |
| `image` | `{ src, alt, ratio?: "square" \| "wide" \| "auto" }` | Consent-first figure |
| `gallery` | `{ items: [{ src, alt }] }` | List of consent-first figures, responsive grid |

Image behavior:

- The shared response runtime admits only public HTTPS hostnames with no credentials, explicit port or local/invalid suffixes. The view independently refuses anything other than `https:` with a host; malformed data renders the alt fallback without a load button or `<img>`.
- Before consent, the SSR/initial markup shows only the visible hostname, the alt text and a native **Preview image** button (`chat.previewImage`). The full URL and `src` are not present in the DOM. The hostname check is not a DNS sandbox; the click is the network boundary.
- Clicking the button mounts `<img src={src} alt={alt} referrerPolicy="no-referrer" decoding="async">`; no automatic request is made before the click.
- A failed load returns to the host/alt prompt with the existing `files.imageLoadFailed` message in a `role="alert"` region; the button can retry with a fresh `<img>` key.
- Gallery items each have their own consent and failure state.
- Copy comes from existing i18n keys (`chat.previewImage`, `files.imageLoadFailed`), so image views expect the app's `I18nProvider`. A direct view caller is responsible for validating `src`; generated reply data reaches it only through the stricter runtime.

### Native controls

| Type | Props | Value type | Rendering and behavior |
| --- | --- | --- | --- |
| `checkbox` | `{ label }` | `boolean` | Native checkbox inside a labelled `label` |
| `slider` | `{ label, min, max, step }` | `number` | Labelled native `input[type=range]` with bound `min`/`max`/`step` and an `<output>` display; value clamps to the range |
| `number` | `{ label, min, max, step }` | `number` | Editable native `input[type=number]` (`inputMode="decimal"`); incomplete/invalid drafts stay editable with `aria-invalid` and revert on blur, Enter or Escape |
| `input` | `{ label }` | `string` | Single-line native text input, `maxLength=256`, truncated with `sliceText()` so surrogate pairs are never split |
| `radio` | `{ label, options: string[] }` | `string` | `fieldset`/`legend` and native radios sharing one generated name; falls back to the first option |
| `select` | `{ label, options: string[] }` | `string` | Labelled native `select`; falls back to the first option |
| `tabs` | `{ label, options: string[] }` | `string` | ARIA `tablist`/`tab`/`tabpanel`, roving `tabIndex`, Arrow/Home/End keyboard support with RTL-aware arrows; renders only `children[selected option index]` |
| `expand` | `{ label }` | `boolean` | Disclosure `button` with `aria-expanded`/`aria-controls`; children stay in a `hidden` panel when closed |

All controls are controlled when the host passes a matching external `value`: the external value is authoritative and wins immediately if `onChange` is rejected, so the view never keeps a wrong local value out of sync with the host's state. Without an external value they fall back to local state and still call `onChange`. `slider` and `number` require `min`, `max` and `step`; missing or invalid bounds fall back to `0…100` and step `1`, with inverted bounds put in ascending order.

Number editing details: while the user has an incomplete string (for example cleared text, `-`, or a value outside the range/step), the draft remains visible and editable without calling `onChange`. A complete valid entry calls `onChange` and returns display authority to the external value (or updates local state when uncontrolled); blur, Enter or Escape clears an incomplete draft back to the last valid value.

Tabs keyboard behavior: ArrowRight/ArrowLeft move to the next/previous option (reversed in RTL), Home/End jump to the ends; focus moves with selection. Inactive tabs have `tabIndex={-1}` and no dangling `aria-controls`; the active panel is labelled by the active tab.

## Styling and accessibility notes

- Every color comes from `--bg`, `--bg-subtle`, `--bg-hover`, `--bg-selected`, `--border`, `--text`, `--text-muted`, `--text-dim`, `--accent`, `--success`, `--warning`, `--danger`, `--font-mono` and `--chat-font-size-offset`; there are no hardcoded theme colors and no `url()`/network imports.
- Layouts and timeline/comparison use logical properties (`margin-inline`, `padding-inline`, `border-inline-start`, `inset-inline-start`) and the text/inputs use `dir="auto"` or explicit `dir="ltr"` for hostnames.
- Focus-visible outlines use `--accent`; touch targets grow to at least 44px under `pointer: coarse`; inputs/selects use 16px text on touch to avoid browser zoom.
- Transitions are disabled under `prefers-reduced-motion: reduce`.
- Timeline and gallery list styles reset Markdown defaults with scoped selectors; `.response-expand-panel[hidden]` has a scoped `display: none` so hidden children never show.
- Layout styling uses direct-child selectors for gap, align, columns and mobile breakpoints, so nested layouts keep their own settings.

## Tests

`components/ResponseViews.test.mjs` runs SSR through `jiti` and `react-dom/server`:

```sh
node --experimental-strip-types --test components/ResponseViews.test.mjs
node_modules/.bin/eslint components/ResponseViews.tsx components/ResponseViews.test.mjs
```

Coverage includes the complete supported type list, layout attributes and titles, hostile text escaping, semantic lists, metric/progress clamping, image/gallery consent and non-https rejection, all control states and fallbacks, tabs' active-only child rendering, expand's hidden panel, stylesheet token/direct-selector/responsive checks and a source scan for HTML injection, storage, network calls and auto-loading images.

## Integration notes

- The host must globally import `app/response-views.css`; the views do not import it themselves.
- The shared registry owns validation, versioning and the fallback to code; `ResponseView` assumes validated scalar props but still defensively normalizes enums, clamps numeric bounds and ignores unsupported types.
- No new i18n keys were added; image views use the existing `chat.previewImage` and `files.imageLoadFailed` messages.
- No chart, status, expression or button behavior lives here; those remain the host's responsibility.
