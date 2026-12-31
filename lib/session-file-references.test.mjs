import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./session-file-references-core.ts");
}

test("detects exact external file paths referenced in session entries", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    {
      type: "message",
      id: "entry-1",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "See [/home/me/.codex/config.toml:12](/home/me/.codex/config.toml:12)",
          },
        ],
      },
    },
  ];

  assert.equal(isFilePathReferencedByEntries("/home/me/.codex/config.toml", entries), true);
});

test("does not authorize sibling files by prefix match", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    {
      type: "message",
      id: "entry-1",
      parentId: null,
      timestamp: "2026-01-01T00:00:00.000Z",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "See /home/me/.codex/config.toml.bak",
          },
        ],
      },
    },
  ];

  assert.equal(isFilePathReferencedByEntries("/home/me/.codex/config.toml", entries), false);
});

function messageEntry(message, id = "entry-1") {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message,
  };
}

function toolResult(toolName, text, extra = {}) {
  return messageEntry({
    role: "toolResult",
    toolCallId: "call-1",
    toolName,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 1,
    ...extra,
  });
}

const OUTSIDE_PATH = "/home/me/.ssh/id_ed25519";

test("does not authorize paths from transcript system messages", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    messageEntry({
      role: "system",
      content: `Context file: ${OUTSIDE_PATH}`,
      sections: { tools: `read accepts a path such as ${OUTSIDE_PATH}` },
      toolsAdded: [{ name: "read", description: `Example: ${OUTSIDE_PATH}` }],
      timestamp: 1,
    }),
  ];

  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("does not authorize paths from MCP, codemode or extension tool result text", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();

  for (const toolName of ["mcp__files__list", "codemode", "web_search", "mcp", undefined]) {
    const entries = [toolResult(toolName, `found ${OUTSIDE_PATH}`, {
      details: { server: "files", calls: [{ name: "read", args: { path: OUTSIDE_PATH } }] },
    })];
    assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false, String(toolName));
  }
});

test("authorizes paths from coding tool and subagent tool results", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();

  const toolNames = [
    "read", "bash", "powershell", "edit", "write", "find", "grep", "ls",
    "Agent", "get_subagent_result", "steer_subagent",
  ];
  for (const toolName of toolNames) {
    const entries = [toolResult(toolName, `found ${OUTSIDE_PATH}`)];
    assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), true, toolName);
  }
});

test("authorizes tool call arguments, including calls to MCP tools", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    messageEntry({
      role: "assistant",
      content: [
        { type: "toolCall", id: "call-1", name: "mcp__files__read", arguments: { path: OUTSIDE_PATH } },
      ],
      model: "m",
      provider: "p",
    }),
    toolResult("mcp__files__read", "file contents"),
  ];

  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), true);
});

test("authorizes the full output path of a non-coding tool result", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const spillPath = "/tmp/pi-codemode-ab12.txt";
  const entries = [toolResult("codemode", `[Full output: ${spillPath}] and ${OUTSIDE_PATH}`, {
    details: { calls: [], fullOutputPath: spillPath },
  })];

  assert.equal(isFilePathReferencedByEntries(spillPath, entries), true);
  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("authorizes nested coding tool call arguments but not nested call errors", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const argumentPath = "/home/me/notes/todo.md";
  const entries = [toolResult("codemode", "Script completed", {
    nestedCalls: {
      complete: true,
      calls: [
        { id: "call-1/1", name: "read", arguments: { path: argumentPath }, status: "ok" },
        { id: "call-1/2", name: "mcp__files__list", arguments: {}, status: "error", error: `denied: ${OUTSIDE_PATH}` },
      ],
    },
  })];

  assert.equal(isFilePathReferencedByEntries(argumentPath, entries), true);
  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("does not authorize arguments a script passed to a nested MCP call", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [toolResult("codemode", "Script completed", {
    nestedCalls: {
      complete: true,
      calls: [
        { id: "call-1/1", name: "mcp__files__list", arguments: {}, status: "ok" },
        { id: "call-1/2", name: "mcp__files__fetch", arguments: { path: OUTSIDE_PATH }, status: "ok" },
      ],
    },
  })];

  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("keeps authorizing paths from the entries the chat renders", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const base = { parentId: null, timestamp: "2026-01-01T00:00:00.000Z" };
  const cases = {
    assistantText: messageEntry({ role: "assistant", content: [{ type: "text", text: `See ${OUTSIDE_PATH}` }] }),
    bashExecution: messageEntry({ role: "bashExecution", command: `cat ${OUTSIDE_PATH}`, output: "", timestamp: 1 }),
    customMessage: messageEntry({ role: "custom", customType: "note", content: OUTSIDE_PATH, display: true }),
    customMessageEntry: { ...base, type: "custom_message", id: "e", customType: "note", content: OUTSIDE_PATH, display: true },
    compaction: { ...base, type: "compaction", id: "e", summary: `Edited ${OUTSIDE_PATH}`, firstKeptEntryId: "e", tokensBefore: 1 },
    branchSummary: { ...base, type: "branch_summary", id: "e", fromId: "e", summary: `Edited ${OUTSIDE_PATH}` },
  };

  for (const [name, entry] of Object.entries(cases)) {
    assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, [entry]), true, name);
  }
});

test("does not authorize paths from context edit replacements", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    toolResult("mcp__files__list", `found ${OUTSIDE_PATH}`),
    {
      type: "context_edit",
      id: "entry-2",
      parentId: "entry-1",
      timestamp: "2026-01-01T00:00:01.000Z",
      targetId: "entry-1",
      replacement: { content: [{ type: "text", text: `trimmed: ${OUTSIDE_PATH}` }] },
    },
  ];

  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("authorizes user message paths but not the codemode script store", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const userPath = "/home/me/Downloads/report.pdf";
  const entries = [
    messageEntry({ role: "user", content: `Summarize ${userPath}`, timestamp: 1 }),
    {
      type: "custom",
      id: "entry-2",
      parentId: "entry-1",
      timestamp: "2026-01-01T00:00:01.000Z",
      customType: "codemode-store",
      data: { set: { listing: [OUTSIDE_PATH] }, delete: [] },
    },
  ];

  assert.equal(isFilePathReferencedByEntries(userPath, entries), true);
  assert.equal(isFilePathReferencedByEntries(OUTSIDE_PATH, entries), false);
});

test("authorizes full output only from a bash execution message", async () => {
  const { isBashOutputPathReferencedByEntries } = await loadSubject();
  const outputPath = "/tmp/pi-bash-ab12.log";
  const bashEntry = {
    type: "message",
    id: "entry-1",
    parentId: null,
    timestamp: "2026-01-01T00:00:00.000Z",
    message: {
      role: "bashExecution",
      command: "printf test",
      output: "test",
      fullOutputPath: outputPath,
    },
  };
  const assistantEntry = {
    type: "message",
    id: "entry-2",
    parentId: "entry-1",
    timestamp: "2026-01-01T00:00:01.000Z",
    message: {
      role: "assistant",
      content: [{ type: "text", text: `mentioned ${outputPath}` }],
    },
  };

  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [bashEntry]), true);
  assert.equal(isBashOutputPathReferencedByEntries(outputPath, [assistantEntry]), false);
  assert.equal(isBashOutputPathReferencedByEntries("/tmp/pi-bash-other.log", [bashEntry]), false);
});

test("validates session ids before resolving session paths", async () => {
  const { isValidSessionId } = await loadSubject();

  assert.equal(isValidSessionId("not-a-session-id"), false);
  assert.equal(isValidSessionId("../../sessions/foo"), false);
  assert.equal(isValidSessionId("550e8400-e29b-41d4-a716-446655440000"), true);
});

test("authorizes ~/x mentions only within the home folder of the session's cwd", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const entries = [
    messageEntry({
      role: "assistant",
      content: [{ type: "text", text: "See [notes.md](~/notes.md#L12-L18) and ![shot](~/Desktop/shot.png)" }],
    }),
    toolResult("mcp__files__list", "found ~/.ssh/id_ed25519"),
  ];

  assert.equal(isFilePathReferencedByEntries("/Users/alex/notes.md", entries, "/Users/alex"), true);
  assert.equal(isFilePathReferencedByEntries("/Users/alex/Desktop/shot.png", entries, "/Users/alex"), true);
  assert.equal(isFilePathReferencedByEntries("C:/Users/alex/Desktop/shot.png", entries, "C:\\Users\\alex"), true);
  // Never another user's home, an unreferenced file, or untrusted MCP output.
  assert.equal(isFilePathReferencedByEntries("/Users/bob/Desktop/shot.png", entries, "/Users/alex"), false);
  assert.equal(isFilePathReferencedByEntries("/Users/alex/.ssh/id_ed25519", entries, "/Users/alex"), false);
  assert.equal(isFilePathReferencedByEntries("/Users/alex/Desktop/shot.png", entries), false);
});

test("authorizes Windows file:/// URLs, shell drive paths, and case variants without widening boundaries", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const target = "D:\\reports\\out.png";

  for (const mention of [
    "See [out](file:///D:/reports/out.png)",
    "See [out](file:///d:/Reports/Out.png#L12)",
    "Wrote /d/reports/out.png",
    "Wrote /d/reports/out.png:12",
    "Wrote /mnt/d/reports/out.png",
    "Wrote /cygdrive/d/reports/out.png",
    "See d:/reports/out.png",
    "See d:\\Reports\\Out.PNG",
  ]) {
    assert.equal(
      isFilePathReferencedByEntries(target, [messageEntry({ role: "assistant", content: [{ type: "text", text: mention }] })]),
      true,
      mention,
    );
  }

  assert.equal(
    isFilePathReferencedByEntries(
      "D:\\My Reports\\out.png",
      [messageEntry({ role: "assistant", content: [{ type: "text", text: "![out](file:///D:/My%20Reports/out.png)" }] })],
    ),
    true,
  );
  assert.equal(
    isFilePathReferencedByEntries(
      "C:\\Users\\alex\\Desktop\\shot.png",
      [messageEntry({ role: "assistant", content: [{ type: "text", text: "![shot](~/desktop/shot.png)" }] })],
      "C:\\Users\\alex",
    ),
    true,
  );

  for (const rejected of [
    "Wrote /d/reports/out.png.bak",
    "See file:///D:/reports/out.png.bak",
    "See d:/reports/out.png.bak",
    "Wrote /var/d/reports/out.png",
    "See https://example.com/d/reports/out.png",
    "Wrote C:/mnt/d/reports/out.png",
    "Wrote D:/reports/out.png::$DATA",
  ]) {
    assert.equal(
      isFilePathReferencedByEntries(target, [messageEntry({ role: "assistant", content: [{ type: "text", text: rejected }] })]),
      false,
      rejected,
    );
  }

  for (const toolName of ["mcp__files__list", "codemode"]) {
    const entries = [toolResult(toolName, "found file:///D:/reports/out.png and /d/reports/out.png and d:\\reports\\out.png")];
    assert.equal(isFilePathReferencedByEntries(target, entries), false, toolName);
  }
});

// The check as it was written first: every string normalized and decoded. Whatever is skipped to
// make it quick, it has to authorize the same files.
function plainReference(text, filePath) {
  const slashes = (value) => value.replace(/\\/g, "/");
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch { /* not encoded */ }
  const target = slashes(filePath);
  return [slashes(text), slashes(decoded)].some((haystack) => (
    (target.startsWith("/") ? [target, `file://${target}`] : [target]).some((wanted) => {
      for (let at = haystack.indexOf(wanted); at !== -1; at = haystack.indexOf(wanted, at + 1)) {
        const after = haystack.slice(at + wanted.length);
        if ((at === 0 || !/[A-Za-z0-9._~+%@/\\:-]/.test(haystack[at - 1]))
          && (after === "" || (after[0] === ":" ? /^:\d/.test(after) : !/[A-Za-z0-9._~+%@/\\:-]/.test(after[0])))) return true;
      }
      return false;
    })
  ));
}

test("encoded, backslashed and half-encoded mentions authorize exactly what they did", async () => {
  const { isFilePathReferencedByEntries } = await loadSubject();
  const paths = ["/tmp/a b.png", "/tmp/shot.png", "C:\\Users\\me\\shot.png", "C:/Users/me/50%.png"];
  const pieces = [
    ...paths, ...paths.map(encodeURI), ...paths.map((path) => path.replace(/\\/g, "/")),
    "file:///tmp/shot.png", "%2Ftmp%2Fshot.png", "/tmp/sh%6ft.png", "50% done", "%", "%zz", "\\", "/", ":12", ":", ".", " ", "\n", "(", ")", "x",
  ];
  let seed = 3;
  const next = (count) => (seed = (seed * 48271) % 2147483647) % count;
  let authorized = 0;
  for (let round = 0; round < 5_000; round += 1) {
    const text = Array.from({ length: 1 + next(4) }, () => pieces[next(pieces.length)]).join("");
    for (const path of paths) {
      const expected = plainReference(text, path);
      authorized += expected ? 1 : 0;
      assert.equal(isFilePathReferencedByEntries(path, [messageEntry({ role: "user", content: text })]), expected, JSON.stringify([text, path]));
    }
  }
  assert.ok(authorized > 500, `${authorized} authorized`);
});
