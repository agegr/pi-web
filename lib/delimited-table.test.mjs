import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  alias: { "@": fileURLToPath(new URL("..", import.meta.url)) },
});
const { DelimitedTable } = await jiti.import("../components/DelimitedTable.tsx");
const {
  columnOffsets,
  delimiterForPath,
  detectCsvDelimiter,
  isDelimitedTablePath,
  measureColumnWidths,
  parseDelimitedRecords,
  parseDelimitedTable,
  visibleColumnRange,
  visibleRowRange,
  MAX_COLUMN_WIDTH,
  MIN_COLUMN_WIDTH,
} = await jiti.import("./delimited-table.ts");

test("recognizes .csv and .tsv only", () => {
  assert.equal(isDelimitedTablePath("/tmp/a.csv"), true);
  assert.equal(isDelimitedTablePath("C:\\data\\b.TSV"), true);
  assert.equal(isDelimitedTablePath("/tmp/a.json"), false);
  assert.equal(isDelimitedTablePath("/tmp/csv"), false);
  assert.equal(delimiterForPath("/tmp/a.tsv"), "\t");
});

test("quoted empty records remain distinct from blank lines", () => {
  assert.deepEqual(parseDelimitedRecords('name\n""\n\nnext\n""', ","), {
    records: [["name"], [""], ["next"], [""]],
    lines: [1, 2, 4, 5],
  });
  assert.deepEqual(parseDelimitedTable('""\r\nvalue\r\n', "column.csv"), {
    columns: [""], headerLine: 1, rows: [["value"]], rowLines: [2],
  });
  assert.deepEqual(parseDelimitedRecords('name\n""', ",", { complete: false }).records, [["name"]]);
  assert.deepEqual(parseDelimitedRecords('name\n""\n', ",", { complete: false }).records, [["name"], [""]]);
});

test("parses RFC 4180 quoting: delimiters, doubled quotes and line breaks inside quotes", () => {
  const { records } = parseDelimitedRecords('a,"b,c","say ""hi""","two\nlines"\n', ",");
  assert.deepEqual(records, [["a", "b,c", 'say "hi"', "two\nlines"]]);
});

test("ends records at LF or CRLF and keeps a CR inside quotes", () => {
  const { records } = parseDelimitedRecords('a,b\r\n"x\r\ny",z\r\n', ",");
  assert.deepEqual(records, [["a", "b"], ["x\r\ny", "z"]]);
});

test("keeps empty fields, skips blank lines and a byte order mark", () => {
  const { records } = parseDelimitedRecords("\ufeffa,,c\n\n,\n\r\nd,e,\n", ",");
  assert.deepEqual(records, [["a", "", "c"], ["", ""], ["d", "e", ""]]);
});

test("a last record without a line break still counts at the end of the file", () => {
  assert.deepEqual(parseDelimitedRecords("a,b\nc,d", ",").records, [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseDelimitedRecords("a,b\nc,", ",").records, [["a", "b"], ["c", ""]]);
});

test("is lenient with stray quotes", () => {
  const { records } = parseDelimitedRecords('5" disk,"quoted"tail,x\n', ",");
  assert.deepEqual(records, [['5" disk', "quotedtail", "x"]]);
  // An unterminated quote at the end of the whole file keeps what it holds.
  assert.deepEqual(parseDelimitedRecords('a,"open\nstill', ",").records, [["a", "open\nstill"]]);
});

test("a loaded prefix of a file drops its cut last record", () => {
  const options = { complete: false };
  assert.deepEqual(parseDelimitedRecords("a,b\nc,d\ne,", ",", options).records, [["a", "b"], ["c", "d"]]);
  // Cut inside a quoted field that spans lines.
  assert.deepEqual(parseDelimitedRecords('a,b\nc,"one\ntw', ",", options).records, [["a", "b"]]);
  // Cut between the CR and the LF of a CRLF.
  assert.deepEqual(parseDelimitedRecords("a,b\r\nc,d\r", ",", options).records, [["a", "b"]]);
  // Ending on a line break, nothing is cut.
  assert.deepEqual(parseDelimitedRecords("a,b\nc,d\n", ",", options).records, [["a", "b"], ["c", "d"]]);
});

test("numbers each record by the file line it starts on", () => {
  const { lines } = parseDelimitedRecords('h1,h2\n\nx,"1\n2\n3"\r\ny,z\n', ",");
  assert.deepEqual(lines, [1, 3, 6]);
});

test("detects a .csv file's delimiter from its first records", () => {
  assert.equal(detectCsvDelimiter("a;b;c\n1,5;2,5;3\n4;5;6\n"), ";");
  assert.equal(detectCsvDelimiter("a,b\n\"x;y\",z\n"), ",");
  assert.equal(detectCsvDelimiter("a\tb\n1\t2\n"), "\t");
  assert.equal(detectCsvDelimiter("a|b|c\n1|2|3\n"), "|");
  // One column, or nothing to go on: comma.
  assert.equal(detectCsvDelimiter("value\n1\n2\n"), ",");
  assert.equal(detectCsvDelimiter(""), ",");
});

test("builds the table: header row, ragged rows padded, line numbers kept", () => {
  const table = parseDelimitedTable("name,note\nalice,plain\nbob,\"two\nlines\",extra\ncarol\n", "/tmp/a.csv");
  assert.deepEqual(table.columns, ["name", "note", ""]);
  assert.equal(table.headerLine, 1);
  assert.deepEqual(table.rows, [["alice", "plain"], ["bob", "two\nlines", "extra"], ["carol"]]);
  assert.deepEqual(table.rowLines, [2, 3, 5]);
});

test("a .tsv file always splits on tabs", () => {
  const table = parseDelimitedTable("a,b\tc\n1,2\t3\n", "/tmp/a.tsv");
  assert.deepEqual(table.columns, ["a,b", "c"]);
  assert.deepEqual(table.rows, [["1,2", "3"]]);
});

test("an empty file has no table", () => {
  assert.deepEqual(parseDelimitedTable("\n\n", "/tmp/a.csv"), { columns: [], headerLine: 0, rows: [], rowLines: [] });
});

test("sizes columns to their content within bounds, wide characters counting twice", () => {
  const [narrow, wide, cjk] = measureColumnWidths(
    ["id", "note", "名"],
    [["7", "x".repeat(200), "中文中文中文中文"], ["42", "", ""]],
  );
  assert.equal(narrow, MIN_COLUMN_WIDTH);
  assert.equal(wide, MAX_COLUMN_WIDTH);
  assert.ok(cjk > measureColumnWidths(["n"], [["abcdefgh"]])[0]);
});

test("renders only the rows around the viewport", () => {
  assert.deepEqual(visibleRowRange(0, 26, 0, 500, 10), { start: 0, end: 0 });
  assert.deepEqual(visibleRowRange(10_000, 26, 0, 520, 10), { start: 0, end: 30 });
  assert.deepEqual(visibleRowRange(10_000, 26, 2600, 520, 10), { start: 90, end: 130 });
  // Past the end (a shrunk file, a stale scroll position) stays in range.
  assert.deepEqual(visibleRowRange(50, 26, 1_000_000, 520, 10), { start: 50, end: 50 });
  // Unmeasured viewport: a sensible first screen.
  assert.ok(visibleRowRange(10_000, 26, 0, 0, 10).end > 20);
});

test("variable-width windows include partial columns but not their exact neighbours", () => {
  const offsets = columnOffsets([64, 420, 80, 110, 64]);
  assert.deepEqual(offsets, [0, 64, 484, 564, 674, 738]);
  assert.deepEqual(visibleColumnRange(offsets, 64, 420, 0), { start: 1, end: 2 });
  assert.deepEqual(visibleColumnRange(offsets, 63.5, 421, 0), { start: 0, end: 3 });
  assert.deepEqual(visibleColumnRange(offsets, 64, 420, 1), { start: 0, end: 3 });
  assert.deepEqual(visibleColumnRange(offsets, 674, 64, 1), { start: 3, end: 5 });
  assert.deepEqual(visibleColumnRange(offsets, 900, 64, 0), { start: 5, end: 5 });
  assert.deepEqual(visibleColumnRange(columnOffsets([]), 0, 0, 3), { start: 0, end: 0 });
});

test("wide previews bound initial cells and keep full dimensions and gutter indices", () => {
  for (const [filePath, delimiter] of [["a.csv", ","], ["a.tsv", "\t"]]) {
    const content = (Array(1000).fill("x").join(delimiter) + "\n").repeat(101);
    const html = renderToStaticMarkup(createElement(DelimitedTable, {
      content, filePath, complete: true, scrollRef: { current: null },
    }));
    assert.match(html, /aria-rowcount="101" aria-colcount="1001"/);
    assert.match(html, /width:64056px/);
    const headers = html.match(/role="columnheader"/g).length;
    const rows = html.match(/role="rowheader" aria-colindex="1"/g).length;
    assert.ok(headers > 0 && headers < 25);
    assert.ok(rows > 1 && rows < 101);
    assert.equal(html.match(/role="cell"/g).length, headers * (rows - 1));
    assert.equal(html.match(/aria-colindex="2"/g).length, rows);
  }
});
