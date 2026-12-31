import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true, jsx: { runtime: "automatic" } });
const { RelocateSessionsDialog } = await jiti.import("./RelocateSessionsDialog.tsx");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");

const plan = {
  sourceProjectKey: "/work/a",
  sourceRoot: "/work/a",
  targetCwd: "/work/b",
  targetProjectRoot: "/work/b",
  targetProjectKey: "/work/b",
  families: [
    {
      rootSessionId: "s1",
      title: "Ready chat",
      oldCwd: "/work/a",
      newCwd: "/work/b",
      status: "ready",
      blockers: [],
      members: [{ sessionId: "s1", kind: "root", oldPath: "/sessions/a/s1.jsonl", oldCwd: "/work/a", newCwd: "/work/b", newPath: "/sessions/b/s1.jsonl", status: "ready", blockers: [], running: false, unsaved: false }],
      defaultSelected: true,
    },
    {
      rootSessionId: "s2",
      title: "Running chat",
      oldCwd: "/work/a",
      newCwd: "/work/b",
      status: "blocked",
      blockers: ["running"],
      members: [{ sessionId: "s2", kind: "root", oldPath: "/sessions/a/s2.jsonl", oldCwd: "/work/a", newCwd: "/work/b", newPath: "/sessions/b/s2.jsonl", status: "blocked", blockers: ["running"], running: true, unsaved: false }],
      externalReferences: [{ sessionId: "fork", running: true, status: "blocked" }],
      defaultSelected: false,
    },
  ],
};

test("relocation dialog defaults note off, selects ready families, disables blocked ones", () => {
  const html = renderToStaticMarkup(React.createElement(
    I18nProvider,
    {},
    React.createElement(RelocateSessionsDialog, {
      plan,
      busy: false,
      error: null,
      onCancel: () => {},
      onConfirm: () => {},
    }),
  ));
  assert.match(html, /Change project folder/);
  assert.match(html, /Ready chat/);
  assert.match(html, /Running chat/);
  assert.match(html, /Running — stop it first/);
  assert.match(html, /Add a migration note to each session/);
  assert.match(html, /Hidden from chat and read by the model/);
  assert.match(html, /Move 1/);
  // The note checkbox (the last checkbox in the dialog) starts unchecked,
  // and the blocked family's box is disabled.
  const checkboxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
  assert.equal(checkboxes.length, 4, "select all, two families, and the note option");
  assert.ok(checkboxes.some((box) => /disabled=""/.test(box)), "blocked family is disabled");
  const noteBox = checkboxes.at(-1) ?? "";
  assert.equal(/checked=""/.test(noteBox), false, "note checkbox defaults off");
  assert.equal(/disabled=""/.test(noteBox), false);
});
