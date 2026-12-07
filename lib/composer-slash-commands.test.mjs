import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { extractSlashToken, completeSlashToken } = await createJiti(import.meta.url, {
  tsconfigPaths: true,
}).import("./composer-slash-commands.ts");

const quote = "> the quoted document\n\n";

test("a slash after a quote is a command, and a path is not", () => {
  const draft = `${quote}/sk`;
  assert.deepEqual(extractSlashToken(draft, draft.length), {
    query: "sk",
    start: quote.length,
    end: draft.length,
  });
  assert.equal(extractSlashToken("/compact", "/compact".length)?.query, "compact");
  assert.equal(extractSlashToken("/src/a.ts", "/src/a.ts".length), null);
  assert.equal(extractSlashToken("/src\\a", "/src\\a".length), null);
  assert.equal(extractSlashToken("see /src/a.ts", "see /".length), null, "a slash later in the word still makes it a path");
  assert.equal(extractSlashToken("email me@x", "email me@x".length), null);
});

test("the menu stays closed until the caret is past the slash", () => {
  const draft = `${quote}/`;
  assert.equal(extractSlashToken(draft, quote.length), null);
  assert.deepEqual(extractSlashToken(draft, draft.length), {
    query: "",
    start: quote.length,
    end: draft.length,
  });
  assert.equal(extractSlashToken("/compact", 0), null);
});

test("a command after a quote and prose completes in place", () => {
  const prefix = `${quote}你好 `;
  const draft = `${prefix}/sk and more`;
  const token = extractSlashToken(draft, prefix.length + "/sk".length);
  assert.deepEqual(completeSlashToken(draft, token, "skill:docx"), {
    text: `${prefix}/skill:docx and more`,
    caret: prefix.length + "/skill:docx ".length,
  });
});

test("a command that already starts the draft keeps its suffix and one space", () => {
  assert.deepEqual(completeSlashToken("/co please", extractSlashToken("/co please", 3), "compact"), {
    text: "/compact please",
    caret: "/compact ".length,
  });
  assert.deepEqual(completeSlashToken("/co", extractSlashToken("/co", 3), "compact"), {
    text: "/compact ",
    caret: "/compact ".length,
  });
});
