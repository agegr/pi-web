# Using pi Plugins in Pi Web

[简体中文](./extensions.zh-CN.md)

pi plugins (pi calls them "extensions" or "packages") work in Pi Web as they are.

- There is no "Pi Web version". Install the original.
- Pi Web and the pi command line share one set of plugins. Install in one, and the other has it too.
- A few features work only in a terminal. See [Differences from the terminal](#differences-from-the-terminal).

## Install

1. Open **Settings › Plugins** and click **Add plugin**.
2. Enter the plugin's source:
   - npm package: `npm:@agegr/pi-ask-user`
   - Git repository: `git:https://github.com/user/repo`
   - Local folder: `/absolute/path/to/plugin`
3. Pick **global** (every project) or **project** (this project only).
4. Start a new session. In an open session, click **Reload session** or send `/reload`.

You can also install from a terminal: `pi install npm:@agegr/pi-ask-user`.

Updating, disabling and removing plugins is also under **Settings › Plugins**.

## Plugins with web cards

These plugins draw [web cards](./integrations.md#web-cards-for-extension-tools-and-commands) in Pi Web and keep their TUI in the pi command line.

| Plugin | What it draws |
| --- | --- |
| `npm:@agegr/pi-remote-desktop` | `/desktop`: the screen and sound of the Mac or Windows PC that runs Pi Web, to see and control from a phone or another computer |
| `npm:@agegr/pi-ask-user` | The agent asks you multiple-choice questions in a card. Try `/ask-user-demo` |
| `npm:@agegr/pi-tic-tac-toe` | `/tic-tac-toe`: a board you play against the agent |
| `npm:@agegr/pi-buddy` | `/buddy`: a 3D robot in a tab on the right that follows the agent's activity |
| `npm:pi-context-view` | `/context`: context usage and the hidden system prompt, tools and injections |
| `npm:@quintinshaw/pi-dynamic-workflows` | `/workflows`: running and saved workflows in a tab on the right, with their phases and agent results |
| `npm:pi-resume-check` | `/resume-check`: messages and tool results outside the selected path, plus the latest compaction boundary |

## Where plugins show up

| Plugin feature | Where |
| --- | --- |
| `/` commands | Type `/` in the input box |
| Tools for the agent | The agent calls them; the chat shows a tool card. **Tools** in the top bar lists them all |
| Questions and confirmations | A dialog |
| Notices | A notice in the chat |
| Status (mode, usage, …) | The status bar under the input box |
| Widgets | An entry in the status bar; click to open |
| Custom footer | Under the input box, in place of the status bar |
| Custom header | At the top of the chat |
| Interactive panels (lists, forms, small games) | Above the input box; use the keyboard |
| Web cards | In the chat, or in a tab on the right |
| Model providers | The model selector |
| A suggested next message (such as `npm:pi-next-prompt`) | Grey in the empty input box. Tab or → fills it in, Esc dismisses it; a phone has a button |

## Differences from the terminal

| Feature | In Pi Web | What to do |
| --- | --- | --- |
| A plugin's keyboard shortcuts | Do not work | Use the plugin's `/` command |
| Startup flags (`pi --xxx`) | Cannot be passed | Use the plugin's command or environment variable |
| Taking over the terminal, full-screen programs | Does not work; shows an error | Use Pi Web's own terminal |
| Display width | Headers and widgets: 92 characters. Footers: the width the page has. Panels: as wide as they fit, at most 92 or the width asked for. An overlay that asks for the whole terminal: the chat area | Narrow screens cut headers and widgets off |
| pi themes | Not applied | Change the theme in Pi Web's settings |
| A plugin's own look for tools and messages | Pi Web's cards are used | The content is the same |
| A plugin fills the input box | It replaces what you typed | Send what you are writing first |

## Common questions

**I installed a plugin and nothing happened**

1. Start a new session, or click **Reload session**.
2. A **Chat only** session loads no plugins. Pick another tool preset.
3. A plugin installed in a project needs **Trust project** first. Trust only projects you know: a plugin can run code on your computer.
4. If the plugin failed to load, the session starts with an error notice. **Settings › Plugins** shows its status too.

**I turned a feature on in one session and it is on in the others**

That is a problem in the plugin. All of Pi Web's sessions run in one process, and some plugins keep their switch as a global value. Report it to the plugin's author, with the [For plugin authors](#for-plugin-authors) section.

**After a while the plugin's status is gone**

A session sleeps after 10 idle minutes and restarts when you use it again. What the plugin kept in memory is lost. The chat history is not.

Set the environment variable `PI_WEB_IDLE_TIMEOUT_MS` to change the time (in milliseconds). `0` turns sleeping off.

**A plugin is waiting for my answer, but there is no dialog**

A dialog shows only in its own session. Open that session.

**It is cut off on my phone**

Footers, headers and widgets have a fixed width. A footer and a header can be swiped sideways. Panels are drawn to the width of the screen.

**One session open in two tabs**

Both show the same thing. Answer a dialog in either.

## When something goes wrong

Try the same thing in pi's terminal first.

- It fails in both: report it to the plugin's author.
- It fails only in Pi Web: [open an issue](https://github.com/agegr/pi-web/issues) with the plugin's name and what it does in each.

## For plugin authors

Pi Web runs pi's SDK and adds no options to the extension API. Follow these and your extension works in both the pi CLI and Pi Web.

1. Check `ctx.hasUI` and `ctx.mode`, not `process.stdout.isTTY`. In Pi Web `ctx.hasUI` is `true` and `ctx.mode` is `"tui"`.
2. Keep state per session. Not in `process.env` or module-level variables: all sessions share one process.
3. Use `ctx.cwd`, not `process.cwd()`.
4. Render to the `width` passed to `render()`.
5. Do not depend on `getEditorText()`. It always returns `""`.
6. Give every shortcut (`registerShortcut`) and startup flag (`registerFlag`) a command too.
7. Do not call `tui.stop()`, and do not make blocking synchronous calls.
8. An idle session is closed and restarted. Save what must survive into the session. With background work you can [keep the session open](./integrations.md#extension-session-liveness).

What `ctx.ui` does in Pi Web:

| Call | Result |
| --- | --- |
| `select`, `confirm`, `input`, `editor` | A dialog. `timeout` and `signal` work |
| `notify` | A notice in the chat |
| `setStatus` | The status bar, in key order |
| `setWidget` | An entry in the status bar; click to open |
| `getToolsExpanded` | Always `true`: there is no expand key, so draw a widget in full |
| `setFooter` | Under the input box, in place of the status bar. The footer reads the statuses from `footerData` and draws them |
| `setHeader` | Above the first message |
| `custom` | A panel above the input box; keys go to the component |
| `setEditorText` | Replaces the draft |
| `pasteToEditor` | Inserts at the caret |
| `setEditorComponent` | The editor is not shown. It is drawn empty and gets no keys; text it draws after the caret shows grey in the empty input box, and Tab puts that text in the draft |
| `setTitle`, `setWorkingMessage`, `setWorkingIndicator`, `addAutocompleteProvider`, `onTerminalInput`, `setTheme` | No effect |

Other limits:

- A component's `tui` has no real terminal. It is 92 columns wide, and 40 rows for `custom()`. A `custom()` panel narrower than that on the page (a phone) renders again at the columns it holds, as pi does when its terminal is resized; `tui.terminal.columns` says the same. A footer renders at the columns the page's footer bar holds, narrower or wider than 92.
- An overlay that asks for the whole terminal, as pi's TUI gives it the screen, fills the chat area instead: `ctx.ui.custom(factory, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%" } })`. Its `tui.terminal.columns` and `tui.terminal.rows` are what the area holds (up to 400 by 200), and it renders again when the window is resized. Any other width or height keeps the usual panel.
- `registerMessageRenderer`, `renderCall` and `renderResult` are not run. For your own UI, make a [web card](./integrations.md#web-cards-for-extension-tools-and-commands).
