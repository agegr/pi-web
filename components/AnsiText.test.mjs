import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const { AnsiText } = await jiti.import("./AnsiText.tsx");

function toHtml(text) {
  return renderToStaticMarkup(React.createElement(AnsiText, { text }));
}

test("plain text without escapes passes through unchanged", () => {
  assert.equal(toHtml("hello world"), "<span>hello world</span>");
});

test("24-bit rgb foreground and background colors", () => {
  const html = toHtml(
    "\x1b[48;2;130;202;122m\x1b[38;2;21;24;29ms \x1b[39m\x1b[49m plain",
  );
  assert.match(html, /color:rgb\(21,24,29\)/);
  assert.match(html, /background-color:rgb\(130,202,122\)/);
  assert.match(html, />s <\/span> plain/);
  assert.doesNotMatch(html, /\\x1b/);
});

test("xterm 256-color palette", () => {
  const html = toHtml("\x1b[38;5;196mred\x1b[39m rest");
  assert.match(html, /color:rgb\(255,0,0\)/);
  assert.match(html, />red<\/span> rest/);
});

test("standard 16 colors and full reset", () => {
  const html = toHtml("\x1b[32mgreen\x1b[0m tail");
  assert.match(html, /<span class="ansi-green-fg">green<\/span>/);
  assert.match(html, /tail/);
});

test("palette colors follow the app scheme: classes, 256-color indices 0-15 too", () => {
  const html = toHtml("\x1b[38;5;13mpi\x1b[39m \x1b[95mbright\x1b[39m \x1b[41mbg\x1b[49m");
  assert.match(html, /<span class="ansi-bright-magenta-fg">pi<\/span>/);
  assert.match(html, /<span class="ansi-bright-magenta-fg">bright<\/span>/);
  assert.match(html, /<span class="ansi-red-bg">bg<\/span>/);
  assert.doesNotMatch(html, /style=/);
});

test("decoration codes render as styles (not dropped)", () => {
  const html = toHtml("\x1b[1m bold \x1b[22m tail");
  assert.match(html, /font-weight:bold/);
  assert.match(html, / tail/);
});

test("widget text cannot inject HTML (escape_html)", () => {
  const html = toHtml("<script>alert(1)</script>");
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
});

test("OSC 8 hyperlinks open in a new tab", () => {
  const html = toHtml("Preview: \x1b]8;;https://example.com/\x1b\\example.com\x1b]8;;\x1b\\");
  assert.equal(
    html,
    '<span>Preview: <a target="_blank" rel="noopener noreferrer" href="https://example.com/">example.com</a></span>',
  );
});

test("link-like text stays escaped", () => {
  const html = toHtml('<a href="https://example.com/">x</a>');
  assert.doesNotMatch(html, /<a /);
  assert.doesNotMatch(html, /target=/);
});

test("newlines inside text are preserved", () => {
  assert.equal(toHtml("line one\nline two"), "<span>line one\nline two</span>");
});

test("styles do not leak between complete widget snapshots", () => {
  assert.match(toHtml("\x1b[31mred"), /class="ansi-red-fg"/);
  assert.equal(toHtml("plain"), "<span>plain</span>");
});

test("draws pi-tui's fake cursor in reverse video and drops its markers", () => {
  const html = toHtml("> \x1b_pi:c\x07\x1b_pi:fc\x07中\x1b_pi:/fc\x07");
  assert.equal(html, '<span>&gt; <span class="ansi-reverse">中</span></span>');
  assert.doesNotMatch(html, /_pi:/);
  assert.doesNotMatch(html, /\x07/);
});

test("reverse video swaps the run's colours (an input's own cursor)", () => {
  assert.equal(toHtml("hel\x1b[7ml\x1b[27mo"), '<span>hel<span class="ansi-reverse">l</span>o</span>');
  assert.equal(
    toHtml("\x1b[35mab\x1b[7m \x1b[27m\x1b[39m"),
    '<span><span class="ansi-magenta-fg">ab</span><span class="ansi-reverse"><span class="ansi-magenta-bg"> </span></span></span>',
  );
  assert.equal(
    toHtml("\x1b[31;44mA\x1b[7mB\x1b[27mC"),
    '<span><span class="ansi-red-fg ansi-blue-bg">A</span><span class="ansi-reverse"><span class="ansi-blue-fg ansi-red-bg">B</span></span><span class="ansi-red-fg ansi-blue-bg">C</span></span>',
  );
});

test("an unterminated pi-tui marker never swallows the following lines", () => {
  const html = toHtml("cut\x1b_pi:fc\nnext line\x07 end");
  assert.match(html, /next line/);
});
