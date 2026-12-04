# 0009 — The file viewer edits one existing text file in place, and stops there

## Status

Proposed. Draft for discussion; nothing is implemented. Accepting it changes
the "IDE or Git client features" item of CONTRIBUTING.md's Out of scope list.

## Context

The file viewer is read-only, and CONTRIBUTING.md lists "editing file
contents" as out of scope: "Editing is left to the agent or to your own
editor." The request keeps coming back regardless: issues #206, #1142 and
#1571, pull requests #464, #801 (Markdown only), #899 (file management with
editing) and #1096 (CodeMirror). Each was declined as turning Pi Web into an
IDE.

The reasoning behind the rule was that a stronger agent makes manual editing
rarer. That holds for edits that take thought. It does not hold for edits
whose description is as long as the edit itself: a typo, one value in a
config file, a line in `.env`, a sentence in a Markdown note or `AGENTS.md`,
taking back one line the agent just got wrong. Asking the agent for these
costs a turn of latency, tokens, a fresh read of the file and a turn of
context that says nothing, and the more the agent writes, the more of these
small corrections there are. A stronger model does not shrink this cost.

The two answers the rule gives cover the desk, not the rest:

- **Your own editor** needs the machine in front of you. Pi Web's reason to
  exist next to the TUI is the other case: LAN access with a password, a phone
  or tablet, the PWA. There, no editor is at hand.
- **The built-in terminal** runs `vim` or `nano`, which work at a keyboard and
  hardly at all on a phone's on-screen keyboard.

Two facts make a narrow editor cheap to admit:

- `/api/files` already writes file contents: an upload may replace an
  existing file (`replaceUploadFile()` in `lib/file-upload.ts`, a staged write
  renamed into place, refusing links and folders). Saving an edit is the same
  kind of write through the same checks, so the security boundary does not
  move.
- pi serializes its own `edit` and `write` tools per file with
  `withFileMutationQueue()`, which the SDK exports. Pi Web runs AgentSessions
  in-process, so a save can queue behind, or ahead of, an agent's write to the
  same file instead of interleaving with it.

The file tree went the same way once: "file management" was declined with
#899 and #1571, and New folder, Rename, Move and Delete came later as a
closed list. This ADR draws the same kind of list for contents.

## Decision

1. **Scope: one existing text file the viewer already shows whole.** The text
   viewer gets an Edit key when the file is editable (decision 5): it was read
   in one chunk (`truncated: false`, so at most `TEXT_PREVIEW_MAX_BYTES`,
   256 KiB), it is not binary, and its bytes survive a round trip through a
   string. Nothing else is editable: no new file, no file past one chunk, no
   image, PDF, notebook, HTML or Markdown *preview* (their source view is a
   text file like any other), no diff.

2. **The editor is a `<textarea>`.** Monospace, the viewer's font size,
   wrapping as the source view does, the browser's own undo, selection,
   spell-check off. No syntax highlighting while editing, no line numbers, no
   editor library: CodeMirror or Monaco brings a dependency, mobile input
   quirks of its own, and every feature request an IDE gets. On a phone a
   textarea is the input the system keyboard, selection handles and dictation
   are built for. Cmd/Ctrl+S saves; Save and Cancel are the only keys, in
   the viewer's existing toolbar. After a save the viewer returns to the view
   it came from (highlighted source, or the Markdown preview).
   - **Tab indents.** A file where indentation matters (YAML, Python, a
     Makefile) is the common case for a one-line fix, and a textarea that gives
     Tab away makes the user count spaces. Tab inserts the file's indent unit
     (a tab if its lines indent with tabs, otherwise the narrowest run of
     leading spaces it has, two when it has none); with several lines selected
     it indents each, and Shift+Tab takes one unit off them. Keyboard
     navigation keeps a way out, as the W3C's guidance for widgets that
     capture Tab asks: Esc lets go of Tab, so the next Tab moves focus as
     usual, until the textarea is focused again. Esc never discards the draft,
     and inside a textarea it never stops the agent (`handleGlobalEscape()`
     already leaves a textarea's Esc to it).

3. **One write: `POST /api/files/<path>?type=write`, `{ content, base }`.**
   It goes through `isApiRequestAllowed()` and the same folder check as the
   other writes (`resolveManagedDirectory()`, `.git` and NTFS stream forms
   refused), and it only replaces: a missing path, a folder or a symbolic link
   is refused, so it cannot create a file or write through a link. The bytes
   are staged beside the file and renamed into place keeping its mode, as
   `replaceUploadFile()` does; that helper is shared rather than copied. The
   write is limited to `TEXT_PREVIEW_MAX_BYTES` plus a margin, since nothing
   larger was editable to begin with.

4. **Conflicts are refused, never merged.** A whole-file `type=read` also
   returns `sha256`, the hash of the bytes it read. Saving sends it as
   `base`. Inside `withFileMutationQueue(<absolute path>)` the server hashes
   the file as it is now; if it differs, the reply is a 409 and nothing is
   written. The viewer keeps the draft and offers Reload (dropping the draft)
   or Copy (the draft to the clipboard); there is no merge view, which would
   be the second diff view CONTRIBUTING.md excludes.
   - A hash, not `fileVersion()` (size and mtime): an agent's one-character
     edit keeps the size, and two writes in one mtime tick look identical.
     `fileVersion()` keeps its job of deciding whether a reconnecting watch
     reloads.
   - The queue closes the window between the check and the rename for pi's
     own tools in this process. A shell command, another process or an
     external editor can still write in that window, as with any editor; the
     hash catches everything that landed before the check.
   - While editing, a watch `change` event does not reload over the draft. It
     shows that the file changed on disk, and the next save will get the 409.
   - Edit stays offered while an agent's `edit` or `write` call on the same
     file is running. The queue and the hash already keep either write from
     overwriting the other unseen, so greying the key out would add per-session
     tracking of which paths are being written and protect nothing more.
   - A save refreshes nothing by itself. The file's watch sees the rename (it
     watches the folder and compares the inode, so a file replaced by rename
     counts as changed) and sends `change`, which reloads the view and reads the git diff again, the
     same path an agent's write takes; there is no second refresh path to keep
     in step with it.

5. **Bytes round-trip exactly, or the file is not editable.** The server
   decides, and the whole-file read reports `editable` with the reason when it
   is false:
   - UTF-8 only, with or without a BOM (kept as it was). Invalid UTF-8 is
     refused: the viewer shows a Latin-1 file with replacement characters, and
     saving would write those. UTF-16 is refused too, as rare enough not to
     carry an encoder for.
   - Line endings: a textarea's value always uses LF, so a file whose line
     breaks are all CRLF is written back with CRLF, and a file with mixed
     endings is not editable. A final newline, present or absent, stays as
     the user leaves it.

6. **The agent is not told.** A save writes the file and nothing else: no
   message, custom entry or notice goes into the session. This is the same as
   the user saving in their own editor while pi runs, which pi already
   handles: its `edit` tool matches exact text, fails on lines that changed,
   and the model reads the file again. Telling the model would change what pi
   writes to sessions, which belongs upstream.

7. **A draft lives in the open viewer and is not lost silently.** It is
   component state, kept while the file's tab stays mounted. A tab with an
   unsaved draft is never the one `updateKeptFileTabIds()` drops, and closing
   it, opening another file in its place, or leaving the page asks first.
   Drafts are not persisted across reloads.

### Still out of scope

Creating files; editing more than one file at a time or "save all"; syntax
highlighting, autocomplete, LSP, formatting or linting on save; find and
replace beyond the browser's own; editing files past one chunk, binary files,
or encodings other than UTF-8; merging a conflict; anything Git. Requests for
these are declined by pointing at this ADR, and the CONTRIBUTING.md item
becomes: "an editor beyond in-place text editing (ADR 0009)".

## Alternatives considered

- **Keep the viewer read-only; the agent or the terminal edits.** Rejected for
  the reason above: it leaves the remote and mobile case, which is Pi Web's own,
  with no usable path for a one-line change.
- **CodeMirror (#1096).** A better desktop editor, but a heavy dependency, a
  second input model on phones, and an open door to the features this ADR
  rules out. A textarea can be replaced later if the narrow scope proves too
  narrow; an editor library is hard to take back.
- **Markdown only (#801).** The type is not what makes an edit small: a
  config value is the most common case. The limits that matter are size,
  encoding and a single existing file.
- **Ask the agent about a selection** (select lines, "change this"). It
  shortens the request, not the agent turn it costs.

## Consequences

- CONTRIBUTING.md's Out of scope item and the "Folder, rename, move, delete"
  section of `docs/agents/files-and-access.md` ("no new file, copy,
  multi-select or editing") change with the implementation, which also adds
  an "In-place editing" section there: the write type, the hash check, the
  editable rules.
- Contributors whose editing PRs were declined will see a narrower version
  land. Their issues can be pointed here.
- New UI strings (Edit, Save, Cancel, the conflict notice, the not-editable
  reasons) in `en`, `zh-CN` and `zh-TW`.
- The demo (`demo/`) is frozen and does not get the editor.
