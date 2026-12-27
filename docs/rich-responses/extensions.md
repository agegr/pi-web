# Response extension declarations

An installed Pi extension can describe static response presentations for its tools beside its Web Card module. Pi Web reads those declarations as plain JSON, without loading the card module or running any third-party frontend code. The declarations use the existing Web Card lifecycle and pi's install, enable, filter and project-trust rules. No new event-bus message, extension API option or dynamic import is added.

## Discovery

A card's declaration file sits next to its module with the module's full filename plus `.responses.json`:

```text
<extension root>/web/card.js
<extension root>/web/card.js.responses.json
```

- Only cards resolved by the existing `resolveWebCards()` result for the session's current tools are considered. The tool must be registered, enabled and present in a live **normal** session. Chat only, side chats and subagents have none.
- A closed session, an uninstalled, disabled, filtered or untrusted extension (which removes the tool), a missing module or a missing sidecar returns an empty list. Untrusting a project takes effect through pi's ordinary resource loading, as it does for the tool and its card.
- The module must be a regular file inside the extension's real root (`realpath`), and the sidecar must resolve inside that same real root. Symlinks that leave the root are refused. Only the exact `<entry>.responses.json` sibling is read; there is no configurable path.
- The sidecar must be a regular file of at most 16 KiB. It is read as UTF-8 JSON with a bounded read. Invalid JSON or an invalid manifest contributes nothing.
- A manifest may hold 1–4 definitions. More than 4 definitions discovered across the session returns none (fail closed).
- When two declarations have the same `type`, every declaration with that conflicting type is rejected. Inside one manifest, a duplicate type rejects the whole manifest.
- Results are sorted by `type` for deterministic output.
- The card module itself is never imported or evaluated by discovery, so a broken or hostile card script cannot run during declaration reading.

`ExtensionUiHost.getResponseExtensions(): ResponseExtension[]` reads sidecars for `getWebCards()` under those checks. The new branch of the existing route is live-only:

```text
GET /api/web-plugins?session=<id>&responses=1
```

It answers `{ "responses": ResponseExtension[] }` with `Cache-Control: no-store`. It never falls back to cards remembered for a folder (`cwd`). For a live wrapper it waits for `waitForStateRead()` before reading, the same way `get_state` waits for `session_start`, so tools and cards registered during first extension binding are present; a blocking dialog releases the wait early. The client hook is:

```ts
useResponseExtensions(sessionId: string | undefined, revision: number): readonly ResponseExtension[]
```

It refetches when `sessionId` or `revision` changes. A new session or revision drops the previous definitions immediately, aborts the old request, and ignores any late response from an older request. A failed, non-OK or malformed response answers empty instead of keeping old definitions. Reconnect events bump `revision`, so definitions are reloaded after a runtime replacement. Passing no session (for example in a narrow panel) makes no request and returns an empty frozen array.

## Manifest shape

`lib/response-extension.ts` is the shared, browser-safe module (no Node imports):

```ts
export type ResponseExtension = {
  type: string;
  version: 1;
  description: string;
  fields: Record<string, "string" | "number" | "boolean">;
  template: unknown;
  example: Record<string, string | number | boolean>;
};
```

A sidecar file contains a JSON array of 1–4 such objects.

| Property | Rule |
| --- | --- |
| `type` | `ext.<toolName>.<slug>`. With a known tool, `<toolName>` must equal that card's tool name. Tool names use `[A-Za-z0-9_.:-]{1,128}`, slugs use `[A-Za-z0-9][A-Za-z0-9_-]{0,63}`. |
| `version` | Number `1` only. |
| `description` | Non-empty single-line text up to 500 characters, no control characters or bidi controls. |
| `fields` | Object of at most 8 entries. Names match `[A-Za-z][A-Za-z0-9_]{0,63}` and cannot be prototype-pollution names. Values are exactly `"string"`, `"number"` or `"boolean"`. |
| `example` | Exact same keys as `fields`; values match each declared type. Numbers must be finite. |
| `template` | One static node tree, described below. |

Every definition has exactly the six keys above. Extra properties, missing keys and wrong types reject the whole manifest.

## Static templates

A node is exactly `{ "type": string, "props": object }`. Only these node types are allowed:

```text
box, row, column, grid, card, divider, text, heading, metric, progress, comparison, timeline
```

Children are the only nested nodes and live in `props.children`, an array of nodes. Any other prop value is static JSON data: strings (up to 4,096 characters), finite numbers, booleans, null, arrays (up to 64 items) and plain objects (up to 64 keys). Functions, non-finite numbers, class instances, arbitrary nodes hidden in data props, and unsafe keys are refused. Unsafe keys include event handlers (`on*`), actions, expressions, remote/network fields and prototype-pollution names such as `action`, `href`, `url`, `remote`, `expression`, `eval`, `script`, `html` and `__proto__`.

A field placeholder is exactly:

```json
{ "field": "score" }
```

It may appear in any static prop value position (including nested objects and arrays) and must name a field declared in `fields`. `expandResponseExtension()` replaces it with that field's scalar value. A placeholder cannot be a node or appear in `children`, and an object with `field` plus any other key is rejected.

Budgets are enforced while parsing and again on expansion: node depth at most 8 from the root node, at most 64 nodes per template, and at most 8 levels of nested static prop data. Manifests over budget return no definitions.

Minimal example matching the documented card shape:

```json
[
  {
    "type": "ext.ask_user.score",
    "version": 1,
    "description": "Show a score metric card",
    "fields": { "score": "number" },
    "template": {
      "type": "card",
      "props": {
        "title": "Result",
        "children": [
          {
            "type": "metric",
            "props": {
              "label": "Score",
              "value": { "field": "score" }
            }
          }
        ]
      }
    },
    "example": { "score": 42 }
  }
]
```

The installed example `examples/pi-ask-user/web/ask-user.ts.responses.json` declares `ext.ask_user.summary` with `questions` and `answered` metrics; `web/` is already in the package's `files` list, so installing or publishing the package includes it.

## Validation and expansion API

```ts
parseResponseExtensions(input: unknown, tool?: string): ResponseExtension[]
```

Validates one manifest (the array), clones it into clean objects and returns `[]` on any failure. When `tool` is supplied, every definition must have that tool's `ext.<toolName>.` prefix and a valid tool name. Duplicate types inside the manifest return `[]`. Parsing never throws.

```ts
expandResponseExtension(definition: ResponseExtension, props: unknown): unknown
```

Revalidates the definition and requires `props` to be a plain object with exactly the declared fields and matching scalar types (finite numbers for `"number"`). It returns a deep-copied node tree with every placeholder replaced by its scalar value, leaving the definition untouched. Malformed definitions, extra or missing props, wrong scalar types, unknown placeholders or budget violations throw an `Error`. Shared parsing never imports Node modules; the Node file reader lives separately in `lib/response-extension-server.ts` (`readResponseExtensions`).

The expanded tree is still data. The page's trusted response registry performs the final registry check and filtering of nodes and props before rendering; declarations add only their declared static nodes, never actions, expressions, scripts, styles, URLs or remote calls. Disabled or removed declarations fall back to ordinary code/text rendering when the hook's session or revision changes or a fetch fails.
