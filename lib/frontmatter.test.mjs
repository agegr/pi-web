import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatFrontmatterValue,
  getFrontmatterTitle,
  parseFrontmatter,
  splitMarkdownMetadata,
} from "./frontmatter.ts";

describe("parseFrontmatter", () => {
  it("accepts the common fence variants (BOM, trailing spaces)", () => {
    const cases = [
      "---\ntitle: Demo\n---\nbody",
      "\uFEFF---\ntitle: Demo\n---\nbody",
      "---   \ntitle: Demo\n---\t\nbody",
      "---\r\ntitle: Demo\r\n---\r\nbody",
      "---\rtitle: Demo\r---\rbody",
    ];

    for (const markdown of cases) {
      assert.deepEqual(parseFrontmatter(markdown), {
        data: { title: "Demo" },
        rest: "body",
      });
    }
  });

  it("removes an empty or malformed fenced block from the returned body", () => {
    assert.deepEqual(parseFrontmatter("---\n---\nbody"), { data: null, rest: "body" });
    assert.deepEqual(parseFrontmatter("---\n[invalid\n---\nbody"), {
      data: null,
      rest: "body",
    });
  });

  it("leaves documents without a leading frontmatter block untouched", () => {
    const markdown = "body\n---\ntitle: Not frontmatter\n---";
    assert.deepEqual(parseFrontmatter(markdown), { data: null, rest: markdown });
  });
});

describe("splitMarkdownMetadata", () => {
  it("splits off a mapping or an empty block as metadata", () => {
    assert.deepEqual(splitMarkdownMetadata("---\ntitle: Demo\n---\nbody"), { data: { title: "Demo" }, body: "body" });
    assert.deepEqual(splitMarkdownMetadata("---\n---\nbody"), { data: null, body: "body" });
  });

  it("keeps any other leading block in the body (#2011)", () => {
    for (const markdown of [
      "---\n\n## Hidden\n\ntext\n\n---\n\nrest",
      "---\n[invalid\n---\nbody",
      "---\n- a\n- b\n---\nbody",
      "body\n---\ntitle: Not frontmatter\n---",
    ]) {
      assert.deepEqual(splitMarkdownMetadata(markdown), { data: null, body: markdown });
    }
  });
});

describe("frontmatter value formatting", () => {
  it("does not recurse forever through YAML aliases", () => {
    const { data } = parseFrontmatter("---\nloop: &loop\n  - *loop\n---\n");
    assert.ok(data);
    assert.equal(formatFrontmatterValue(data.loop), "[Circular]");
  });

  it("uses scalar titles and leaves structured titles for the metadata rows", () => {
    assert.equal(getFrontmatterTitle("  Demo  "), "Demo");
    assert.equal(getFrontmatterTitle(1984), "1984");
    assert.equal(getFrontmatterTitle(false), "false");
    assert.equal(getFrontmatterTitle(["Demo"]), null);
  });
});
