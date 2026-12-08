import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { encodeEditedText, sha256Hex, textEditBlock, textEditInfo } = await jiti.import("./text-edit.ts");

const bytes = (value) => Buffer.from(value, "utf8");

test("UTF-8 text with one kind of line break is editable", () => {
  assert.equal(textEditBlock(bytes("")), null);
  assert.equal(textEditBlock(bytes("a\nb\n")), null);
  assert.equal(textEditBlock(bytes("a\r\nb\r\n")), null);
  assert.equal(textEditBlock(bytes("\uFEFFkey: 值\n")), null);
  const info = textEditInfo(bytes("a\n"));
  assert.deepEqual(info, { editable: true, sha256: sha256Hex(bytes("a\n")) });
});

test("text that would not round-trip is not editable", () => {
  assert.equal(textEditBlock(Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])), "encoding");
  assert.equal(textEditBlock(Buffer.from([0xff, 0xfe, 0x61, 0x00])), "encoding");
  assert.equal(textEditBlock(bytes("a\r\nb\n")), "lineEndings");
  assert.equal(textEditBlock(bytes("a\rb")), "lineEndings");
  assert.deepEqual(textEditInfo(bytes("a\rb")), { editable: false, reason: "lineEndings" });
});

test("a save keeps the file's BOM and line breaks", () => {
  assert.equal(encodeEditedText("x\ny\n", bytes("a\nb\n")).toString("utf8"), "x\ny\n");
  assert.equal(encodeEditedText("x\ny", bytes("a\r\nb")).toString("utf8"), "x\r\ny");
  assert.equal(encodeEditedText("x\n", bytes("\uFEFFa\n")).toString("utf8"), "\uFEFFx\n");
  // A file without line breaks has no style to keep: LF.
  assert.equal(encodeEditedText("x\ny", bytes("a")).toString("utf8"), "x\ny");
});

test("a save refuses CR in the text and a file that stopped being editable", () => {
  assert.throws(() => encodeEditedText("x\r\n", bytes("a\n")), (error) => error.status === 400);
  assert.throws(() => encodeEditedText("x\n", bytes("a\r\nb\n")), (error) => error.status === 409);
});
