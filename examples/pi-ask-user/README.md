# pi-ask-user

An `ask_user` tool for [pi](https://pi.dev): the model asks up to four
multiple-choice questions at once, and waits for the answers. The person can
always answer in their own words instead.

It is also the example web plugin for [Pi Web](https://github.com/agegr/pi-web/blob/main/README.md) ([ADR
0008](https://github.com/agegr/pi-web/blob/main/docs/adr/0008-web-plugins.md)). The pi CLI shows the questions as a
TUI questionnaire. Pi Web draws them as a card in the chat, with the same
extension, and falls back to that questionnaire if the card cannot load.

## Install

```bash
pi install npm:@agegr/pi-ask-user
```

Or in Pi Web: Settings › Plugins, add `npm:@agegr/pi-ask-user`. Then start a
new session. The first one after install says what to try, once:

```text
/ask-user-demo
```

asks the agent to plan a small todo app, and to ask you three questions first
(a language with code previews, storage, and features you can pick several of).
Otherwise the model reaches for `ask_user` on its own when a request is
ambiguous; nothing runs at session start.

From a checkout of this repository, `pi install ./examples/pi-ask-user` loads
the folder where it is, so an edit shows after `/reload`.

## Files

| File | Runs in | What it does |
|---|---|---|
| `extension.ts` | pi | Registers `ask_user`, opens the questionnaire with `ctx.ui.custom`, and sends Pi Web's two messages |
| `questionnaire.ts` | pi | The TUI questionnaire: the CLI's UI, and Pi Web's fallback |
| `first-run.ts` | pi | The one-time hint, remembered by `pi-ask-user.json` in pi's agent dir |
| `answers.ts` | pi | The question and answer shapes, the answer check, and the text the model reads |
| `web/ask-user.ts` | Pi Web's card frame | The card. One self-contained module with no imports, so it copies the shapes it needs |

## The tool

```json
{
  "questions": [
    {
      "question": "Which database should the service use?",
      "header": "Database",
      "options": [
        { "label": "PostgreSQL", "description": "Relational, strong consistency", "preview": "image: postgres:17" },
        { "label": "SQLite", "description": "Single file, zero setup" }
      ],
      "multiSelect": false
    }
  ]
}
```

- 1 to 4 questions, each with 2 to 4 options. `preview` is optional, and is
  shown while that option is focused.
- "Other" is added by the UI, never by the model.
- The answer for each question is `{ selected: string[], other?: string }`. The
  model reads it as text, and the card reads it from the result's `details`.
- Esc or Cancel declines. An answer that names an option the question does not
  have, or picks two in a single-select question, also counts as declined. The
  card's answer comes from the browser, so the extension checks it as it
  checks the TUI's.

## Keys

| | TUI | Card |
|---|---|---|
| Pick an option | number key, or ↑↓ and Enter | number key, or click |
| Toggle (multi-select) | Space or number key | number key, or click |
| Next question | ←→, Tab | ←→, or the tabs |
| Own answer | the last number, then type and Enter | the "Other" field |
| Submit | Enter on Submit | Submit, or Enter in "Other" |
| Cancel | Esc | Esc, or Cancel |

A single-select pick moves on to the next unanswered question. With only one
question, it submits.

## How the two halves connect

```ts
// extension.ts
const value = await ctx.ui.custom((tui, theme, _keybindings, done) => {
  pi.events.emit("pi-web/v1/claim-ui", { toolCallId }); // Pi Web: the card answers this
  return new Questionnaire(questions, theme, () => tui.requestRender(), done);
});

pi.events.emit("pi-web/v1/tool-card", { tool: "ask_user", entry: "./web/ask-user.ts" });
```

The pi CLI ignores both messages. In Pi Web, the card's `card.done(answers)` is
the factory's `done`, so the extension gets its answer the same way in both.
The [author's guide](https://github.com/agegr/pi-web/blob/main/docs/integrations.md#web-cards-for-extension-tools-and-commands)
has the card's whole API.
