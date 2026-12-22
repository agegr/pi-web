# pi-ask-user

An `ask_user` tool for [pi](https://pi.dev). When a request is ambiguous, the
model asks up to four multiple-choice questions at once and waits for your
answers, instead of guessing. You can always answer in your own words.

## Where it works

| Where | What you see |
|---|---|
| pi in a terminal | A questionnaire below the chat, one tab per question |
| [Pi Web](https://github.com/agegr/pi-web/blob/main/README.md) | A card in the chat, with the browser's own controls; the terminal questionnaire if the card cannot load |
| RPC hosts (the VS Code extension, Zed and other ACP clients) | The host's own dialogs, one question at a time |
| A run with no one to answer (`pi -p`, `--mode json`) | Nothing: the model is not offered the tool |

The answer reaches the model in the same form everywhere.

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

Install one question tool: with another one such as
`@juicesharp/rpiv-ask-user-question` installed too, the model sees two tools
that do the same thing.

## Answering

| | Terminal | Pi Web card |
|---|---|---|
| Pick an option | number key, or ↑↓ and Enter | number key, or click |
| Toggle (multi-select) | Space or number key | number key, or click |
| Next question | ←→, Tab | ←→, or the tabs |
| Own answer | the last number, then type | the "Other" field |
| New line in your own answer | Shift+Enter or Ctrl+J | Shift+Enter |
| Note | — | the field below the questions; Enter makes a new line, Ctrl/Cmd+Enter submits |
| Submit | Enter on Submit | Submit, or Enter in "Other" |
| Decline | Esc | Esc, or Cancel |

A single-select pick moves on to the next unanswered question. With only one
question, it submits. Every question needs an answer before Submit. Once
answered or declined, the card shows every question with its options and what
you picked.

In an RPC host, a single-select question is a list of its options plus
"Other", which asks for your own words. A multi-select question asks for the
option numbers, such as `1,3`, and takes your own words after a semicolon:
`1,3; and a README`. Dismissing any dialog declines.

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

- 1 to 4 questions, each with 2 to 4 options. `preview` is optional: a code
  snippet or plain-text mockup shown beside the options while that option is
  focused.
- The model asks in your language, puts the option it recommends first with
  "(Recommended)" on its label, and words each question so it stands on its
  own.
- The model never adds "Other": every question has it. Two questions with the
  same text, or two options with the same label, are sent back for the model to
  fix.
- If you decline, the model is told to stop and wait for you, not to guess or
  ask again.
- The model reads the answers as text. `details` carries the questions and the
  answers, each `{ selected: string[], other?: string }`, or `null` when you
  declined.
- The web card also offers a note field below the questions: optional words
  that supplement the picks without replacing them. Its answer value is then
  `{ answers: Answer[], note: string }` instead of a plain `Answer[]`; the
  extension unwraps both shapes, and the model reads the note as a `Note:` line.
- The recap the card shows after answering carries the note too, under `Notes`.
- The model calls it directly. A codemode script cannot, since
  nothing would show its questions.

## Files

| File | Runs in | What it does |
|---|---|---|
| `extension.ts` | pi | Registers `ask_user`, picks the questionnaire, the dialogs or neither for the host, and sends Pi Web's two messages |
| `questionnaire.ts` | pi | The terminal questionnaire, also Pi Web's fallback |
| `dialogs.ts` | pi | The questions as an RPC host's select and input dialogs |
| `render.ts` | pi | How a call and its answers read in the terminal's transcript |
| `answers.ts` | pi | The question and answer shapes, their checks, and the text the model reads |
| `first-run.ts` | pi | The one-time hint, remembered by `pi-ask-user.json` in pi's agent dir |
| `web/ask-user.ts` | Pi Web's card frame | The card: one self-contained module with no imports, so it copies the shapes it needs |

From a checkout of the pi-web repository, `pi install ./examples/pi-ask-user`
loads the folder where it is, so an edit shows after `/reload`.

## Writing a web card of your own

This package is also the example web plugin for Pi Web
([ADR 0008](https://github.com/agegr/pi-web/blob/main/docs/adr/0008-web-plugins.md)).
The card and the terminal questionnaire answer the same `ctx.ui.custom()` call:

```ts
// extension.ts
const value = await ctx.ui.custom((tui, theme, _keybindings, done) => {
  pi.events.emit("pi-web/v1/claim-ui", { toolCallId }); // Pi Web: the card answers this
  return new Questionnaire(tui, questions, theme, done);
});

pi.events.emit("pi-web/v1/tool-card", { tool: "ask_user", entry: "./web/ask-user.ts" });
```

The pi CLI ignores both messages. In Pi Web, the card's `card.done(answers)` is
the factory's `done`, so the extension gets its answer the same way in both.
The card's answer comes from the browser, so the extension checks it as it
checks the terminal's. The
[author's guide](https://github.com/agegr/pi-web/blob/main/docs/integrations.md#web-cards-for-extension-tools-and-commands)
has the card's whole API.
