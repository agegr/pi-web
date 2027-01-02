# Workspace Terminals

The Explorer terminal action opens or focuses a terminal for its selected cwd
in the right panel's existing tab bar. The + in a terminal's header opens
another shell in the same cwd, in a tab of its own labelled "name (2)",
"name (3)" and so on. Each terminal tab keeps the cwd and number it was
created with. Files still mount only their active viewer; terminal panels stay
mounted behind inactive tabs, hidden panels, and session or project switches.

## Lifecycle

- Each new tab generates a random terminal ID before creation. Creation with
  the same ID and cwd is idempotent, including React Strict Mode's repeated
  effects. An existing ID cannot be reused for another cwd.
- `sessionStorage` retains terminal IDs, cwds, and the active terminal layout
  across refresh. Restored tabs first check the existing server instance and
  never silently start replacement processes after expiry or server restart.
- A new PTY gets a 120-second connection lease. Subscribing cancels expiry;
  the last subscriber leaving starts a new 120-second grace period. This also
  collects creations that never establish their initial connection.
- When the grace period ends, a shell that is still running a program in the
  foreground is kept, so a dev server or a build outlives a page that lost its
  connection (a locked phone, a laptop that slept) or was closed. It is looked
  at again every 120 seconds and expires at the first check that finds the
  shell back at its prompt. The check reads the terminal's foreground process
  group, which is the shell's own at a prompt: Linux reads field 8 (`tpgid`)
  of `/proc/<pid>/stat`; macOS runs `ps -o tpgid=`. Windows has no check, so a
  terminal there expires at the end of the grace period whatever runs in it.
- Only a foreground program keeps a terminal. A background job (`npm run dev &`)
  or a stopped one (Ctrl+Z) does not: it goes with its shell when the
  grace period ends, as before. The shell's child processes are not counted because some
  prompt themes keep a helper running beside an idle prompt (powerlevel10k's
  gitstatusd, zsh-async workers), and such a shell would never expire.
- A closed tab's terminal IDs were in that tab's `sessionStorage`, so no other
  tab reattaches to its terminal; the program runs until it ends or Pi Web
  stops.
- Hiding a panel, switching tabs, and unmounting a component only disconnect
  clients. Explicitly terminating a tab waits for creation and in-flight input
  before deleting the PTY. Restart waits for termination before creating a new
  ID. Failed termination leaves the tab available to retry.
- A shell exit closes the SSE stream and retains its output and exit code in
  the browser. Unobserved server records expire after the same grace period.
- Explicit termination and expiry signal the shell, escalating to SIGKILL after
  two seconds if it ignores SIGHUP. Server shutdown force-kills shells immediately.

## Input

The terminal is an xterm.js that never turns on `screenReaderMode`. That mode
makes xterm drop text an IME commits as `insertText` (xtermjs/xterm.js#3679),
and a Chinese IME types its punctuation that way — no composition, so nothing
else carries the character and `，。！？` never reach the shell. Characters typed
through a composition arrive with the mode on as well; xterm's remaining IME
defects are its own (#5835, #6049, #6259). Turn the mode back on when xterm fixes
#5835 and #6354, and re-check punctuation with a Chinese IME first.

## Transport

Output events carry a monotonically increasing UTF-16 offset in SSE `id`.
Reconnections use `Last-Event-ID` (or `after` on an explicit reconnect) and send
only the missing suffix. The server keeps at most 128 KiB of UTF-16 code units;
an older cursor triggers a terminal reset and bounded history replay. This is
bounded output history, not a serialized full-screen terminal snapshot. Slow
SSE consumers are disconnected once their response queue fills.

The first output event of every connection is history: output from before the
connection. It can hold questions that programs asked the terminal, such as
vim's requests for the cursor position, the colours and the device attributes.
xterm.js answers them again when it draws them, and the programs that asked
have gone, so the browser sends nothing xterm.js emits while it draws that
event. Otherwise the answers arrive at the shell prompt as typed text such as
`0;276;0c`. Keys pressed in those few milliseconds are dropped too. The first
connection to a shell the panel just created is the exception: no page has
answered that output yet, and a shell such as fish 4.1+ waits at startup for
the device attributes.

Input goes out in up to three requests at once, numbered, and the server types
them in that order whichever arrives first; keys typed while all three are out
go together in the next. So a key does not wait a round trip for the one before
it. With many Pi Web tabs open over HTTP/1.1 the browser has fewer connections
left, and fewer requests go out at once. Input that waits 10 seconds for a missing request is refused with all that
follows it, never typed without it. Resizes go beside the input, only the newest
waiting. Large pastes are split without splitting Unicode characters. Failed
input is not retried because its delivery may be ambiguous. Reconnect
attaches to the same process with a fresh writer; restart explicitly replaces
the process.

`bin/prepare-terminal.js` repairs node-pty 1.1.0's macOS spawn-helper executable
bits during installation, including published/npm-installed Pi Web packages.

Pi Web pins node-pty to `1.2.0-beta.15`, which includes Linux x64 and ARM64
prebuilt binaries. Native module loading is deferred until terminal creation,
so missing or incompatible binaries produce a JSON error with repair instructions.
Empty or non-JSON API errors show the HTTP status and direct users to the server log.

If a native binary cannot load, run
`npm rebuild node-pty --build-from-source --ignore-scripts=false --foreground-scripts` from the
installation directory (for npx, the cache directory containing `node_modules`).
On Debian/Ubuntu, install `python3` and `build-essential` first. This forces a
source build instead of reusing a missing or incompatible prebuilt binary.
On Alpine and other musl systems this step is required, after
`apk add python3 make g++`: node-pty only ships glibc binaries.
Restart Pi Web after repair.

## Verification

Run `npm test` for native PTY, lease, output cursor, input queue, and storage
checks. `npm run test:terminal` starts an isolated development server and runs
desktop/mobile browser checks using generated session fixtures. Install the
Playwright Chromium browser first with `npx playwright install chromium`.
The browser check prints the temporary location of its screenshots and log.
