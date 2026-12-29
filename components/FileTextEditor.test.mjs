import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const { applyTextareaEdit } = await jiti.import("./FileTextEditor.tsx");
const { indentEdit } = await jiti.import("../lib/text-editor.ts");

/** A textarea with Safari's editing commands: `insertHTML` drops one line break at the end and answers true. */
function safari(t, value) {
  const commands = [];
  const textarea = {
    value,
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
  };
  const put = (text) => {
    textarea.value = textarea.value.slice(0, textarea.selectionStart) + text + textarea.value.slice(textarea.selectionEnd);
    return true;
  };
  const { document } = globalThis;
  t.after(() => { globalThis.document = document; });
  globalThis.document = {
    execCommand(command, _ui, text = "") {
      commands.push(command);
      return put(command === "insertHTML" ? text.replace(/\n$/, "").replace(/&lt;/g, "<").replace(/&amp;/g, "&") : text);
    },
  };
  return { textarea, commands };
}

for (const [name, value, selection, outdent, expected, command] of [
  ["an empty line at the end of the selection", "alpha\n\nbeta\n", [0, 7], false, "  alpha\n\nbeta\n", "insertText"],
  ["several of them after two lines", "a < b\nc\n\n\nd", [0, 9], false, "  a < b\n  c\n\n\nd", "insertHTML"],
  ["a last line of spaces that Shift+Tab empties", "  a\n  \nb", [0, 6], true, "a\n\nb", "insertText"],
]) {
  test(`Safari keeps ${name}`, (t) => {
    const { textarea, commands } = safari(t, value);
    applyTextareaEdit(textarea, "/file", indentEdit(value, ...selection, "  ", outdent));
    assert.equal(textarea.value, expected);
    assert.deepEqual(commands, [command]);
  });
}
