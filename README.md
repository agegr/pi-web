# Pi Web

[中文文档](./docs/README.zh-CN.md) | [繁體中文](./docs/README.zh-TW.md) | [日本語](./docs/README.ja.md) | [Русский](./docs/README.ru.md)

Local browser UI for the [pi coding agent](https://github.com/earendil-works/pi). Pi Web uses the same local configuration and session files as pi, so you can browse and resume conversations, run agent turns, configure models and resources, and inspect project files from a browser.

<a href="https://agegr.github.io/pi-web/"><img src="https://raw.githubusercontent.com/agegr/pi-web/main/docs/website.svg" height="56" alt="Pi Web website: agegr.github.io/pi-web"></a>

![Pi Web displaying a pi session with structured Markdown, tool calls, and project navigation](https://raw.githubusercontent.com/agegr/pi-web/main/docs/screenshot2.png)

## Features

- **Session workspace**: browse, resume, rename, export, and delete conversations grouped by project, with running state, context usage, cost, and compaction details.
- **Two ways to branch**: **New session** creates an independent session file from an earlier message; **Edit from here** creates a branch inside the current session.
- **Reference another session**: type `#` in the composer, choose a conversation, and include its bounded transcript as historical context in your message.
- **Project file tools**: browse and upload files, inspect Git diffs, and preview source, Markdown, images, audio, PDFs, and DOCX files with automatic refresh.
- **Git worktrees**: switch checkouts from the sidebar while keeping sessions from the same repository grouped together.
- **Web-based configuration**: manage provider login and API keys, models, model tests, plugin packages, and skills without leaving Pi Web.
- **English, Simplified Chinese, Traditional Chinese, Korean, Russian, Arabic, French, and Japanese UI**: Pi Web follows the browser language initially. Change it under Settings → General → Language.

## Quick Start

### Desktop App

| | Download | Requires | Notes |
| --- | --- | --- | --- |
| **Mac** | [Apple silicon](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-arm64.zip) · [Intel](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-macos-x64.zip) | macOS 13.5 or later | Drag it into Applications. If macOS blocks the first launch, click **Open Anyway** in System Settings → Privacy & Security, or run `xattr -dr com.apple.quarantine "/Applications/Pi Web.app"` in Terminal. [Details](./docs/macos-app.md) |
| **Windows** | [x64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-x64.zip) · [Arm64](https://github.com/agegr/pi-web/releases/latest/download/Pi-Web-windows-arm64.zip) | Windows 10 or 11 | Extract it to a folder you keep, not Program Files. If SmartScreen warns, click **More info** → **Run anyway**. [Details](./docs/windows-app.md) |

### From npm

Pi Web requires Node.js 22.19.0 or newer. Check your version with `node --version`, then run:

```bash
npx @agegr/pi-web@latest
```

If no browser opens, go to [http://127.0.0.1:30141](http://127.0.0.1:30141).

To install the `pi-web` command globally:

```bash
npm install -g @agegr/pi-web@latest
pi-web
```

Commands:

```bash
pi-web version          # print the installed version
pi-web status           # list running servers
pi-web stop [--port N]  # stop a running server
pi-web open [--port N]  # open a running server in the browser
pi-web update [--check] # update a global npm install
pi-web set-password     # set the login password
```

To update, run `pi-web stop`, then `pi-web update`. To uninstall, run `npm uninstall -g @agegr/pi-web`.

## Configuration

Options of the `pi-web` command. A command-line option overrides its environment variable.

| Option or environment variable | Purpose | Default |
| --- | --- | --- |
| `--help`, `-h` | Print startup options and exit | — |
| `--port <port>`, `-p <port>`, or `PORT` | Server port | `30141` |
| `--hostname <host>`, `-H <host>`, or `PI_WEB_HOSTNAME` | Bind hostname | `127.0.0.1` |
| `--no-open` or `PI_WEB_NO_OPEN=1` | Do not open a browser automatically | Browser opens |
| `PI_WEB_APP_NAME` | Name of the installed PWA | `Pi Web` |
| `PI_WEB_SKIP_VERSION_CHECK=1` | Disable Pi Web update checks | Unset |
| `PI_WEB_ALLOWED_HOSTS` | Other hostnames Pi Web answers to, such as a reverse proxy's, comma-separated | Unset |
| `PI_WEB_FRAME_ANCESTORS` | Origins allowed to embed Pi Web in an iframe, comma-separated | Same origin only |
| `PI_WEB_WORKTREE_BASE_SUFFIX` | Suffix of the folder new worktrees are created in | `-worktrees` |
| `PI_WEB_PASSWORD` | Password to sign in with; wins over the one set in Settings or with `pi-web set-password`. API clients use Basic Auth with username `pi` | No password |
| `PI_WEB_EASYTIER` | Path of an `easytier-core` to use for phone access instead of a download | Downloaded in Settings |
| `PI_WEB_IDLE_TIMEOUT_MS` | Milliseconds before an idle session closes; `0` keeps it open | `600000` (10 min) |
| `PI_WEB_SHUTDOWN_DEADLINE_MS` | Milliseconds extensions get to handle `session_shutdown` | `5000` (5 s) |
| `PI_CODEMODE_MAX_WORKERS` | Codemode scripts running at once, across all sessions; each may use up to 256 MB | `8` |

For example:

```bash
pi-web -p 8080 --no-open
PI_WEB_APP_NAME='Work Pi' pi-web
```

### Remote Access

Anyone who can reach Pi Web can run commands on your computer through the agent. In the desktop app, choose **Allow Access from Other Devices** in its menu and set a password. From npm, bind to a non-loopback address only with a long random password, and only on a network you trust:

```bash
pi-web set-password
pi-web --hostname 0.0.0.0
```

A running Pi Web takes a new password at once. It is kept in `pi-web-password` in pi's agent folder, readable by you alone; `PI_WEB_PASSWORD` sets one for a single start instead.

The password does not encrypt the connection. Over the internet, use **Settings › Phone access** (beta): it sets up an encrypted connection from your phone. Or use HTTPS through a reverse proxy, or a VPN; add the proxy's hostname to `PI_WEB_ALLOWED_HOSTS`.

In a browser without shared workers (some on Android), many open chats, terminals or previews over plain HTTP make requests wait; see [Serving Pi Web over HTTP/2](./docs/http2.md).

### Docker

Each release publishes an image to `ghcr.io/agegr/pi-web`. See [Running Pi Web in Docker](./docs/docker.md).

### HTTP Proxy

Model requests go through the proxy in `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`.

On macOS or Linux:

```bash
HTTP_PROXY=http://127.0.0.1:7890 \
HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=localhost,127.0.0.1 \
npx @agegr/pi-web@latest
```

On Windows PowerShell:

```powershell
$env:HTTP_PROXY = "http://127.0.0.1:7890"
$env:HTTPS_PROXY = "http://127.0.0.1:7890"
$env:NO_PROXY = "localhost,127.0.0.1"
npx @agegr/pi-web@latest
```

## Notes

- **Shared with pi**: Pi Web uses pi's `~/.pi/agent` (or `PI_CODING_AGENT_DIR`), so sessions, models, settings and sign-ins are the same in both. To share sessions, run Pi Web where pi runs: the same machine, container or WSL.
- **File access**: the file browser shows only the project folders Pi Web knows about, not the whole disk.
- **Git worktrees**: see [Worktrees in Pi Web](./docs/worktrees.md).
- **Integration hooks**: apps that embed Pi Web can replace the session row's context menu, and server-side pi extensions can keep a session from idle shutdown; see [Integration Hooks](./docs/integrations.md).

## Plugins

Pi Web runs [pi's plugins](./docs/extensions.md) as they are. A plugin can also do more here than in a terminal: draw interactive [web cards](./docs/integrations.md#web-cards-for-extension-tools-and-commands) in the chat or in a side tab. Pi Web's own plugins show what that makes possible:

| What Pi Web adds | Example | What it does |
| --- | --- | --- |
| A tool call becomes an interactive card in the chat | [`npm:@agegr/pi-ask-user`](./examples/pi-ask-user/README.md) | The agent asks you multiple-choice questions. Try `/ask-user-demo` |
| You and the agent act on the same card, beside the chat | [`npm:@agegr/pi-tic-tac-toe`](./examples/pi-tic-tac-toe/README.md) | `/tic-tac-toe`: play against the agent |
| 3D graphics in a side tab, following the agent live | [`npm:@agegr/pi-buddy`](./examples/pi-buddy/README.md) | `/buddy`: a 3D robot that reacts to the agent |
| Live video, sound and touch input in a card | [`npm:@agegr/pi-remote-desktop`](./examples/pi-remote-desktop/README.md) | `/desktop`: see and control the Mac or PC running Pi Web from your phone |

Install one by its name in the table, under **Settings › Plugins** or with `pi install <name>`, then start a new session.

## Development

```bash
npm install
npm run dev
```

The development server runs at [http://127.0.0.1:30141](http://127.0.0.1:30141). Run the common checks with:

```bash
npm test
node_modules/.bin/tsc --noEmit
npm run lint
```

`npm run build` replaces the production build in `.next/`. Do not run it in a checkout whose `npm start` server is running.

Before starting on a feature, read [Contributing](./CONTRIBUTING.md) for what is in scope and the pull request checklist.

Contributor guides: [Internationalization](./docs/i18n.md) and [Release process](./docs/release.md).

## Repository Layout

```text
app/             Next.js UI and API routes
components/      React UI components
hooks/           Client state and interaction hooks
lib/             Session, agent, model, file, Git, and security logic
public/          Static assets and PWA files
bin/             npm CLI entrypoint and launch option parsing
packaging/       Desktop apps for macOS and Windows
docs/            Focused user and contributor guides
demo/            Static browser demo published to GitHub Pages (see demo/README.md)
```

See [AGENTS.md](./AGENTS.md) for the development notes and the topic notes in `docs/agents/`.

## License

[MIT](./LICENSE)
