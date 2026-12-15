import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const chatInput = await readFile(new URL("./ChatInput.tsx", import.meta.url), "utf8");

const constant = (name) => Number(chatWindow.match(new RegExp(`const ${name} = (\\d+);`))[1]);

test("the composer's column centres in the transcript's box, its scrollbar gutter included (#1991)", () => {
  // The transcript: a scroll container with a stable gutter and no side
  // padding of its own, the minimap beside it, 16px padding inside it, and
  // the column centred in what is left.
  const transcript = chatWindow.match(/ref=\{scrollContainerRef\}[\s\S]*?className="([^"]+)"/)[1].split(/\s+/);
  assert.ok(transcript.includes("[scrollbar-gutter:stable]"));
  assert.ok(!transcript.some((name) => /^(p|px|pl|pr|border|border-[lrx])(-|$)/.test(name)), "border box less content box must be the gutter alone");
  assert.match(chatWindow, /ref=\{scrollContainerRef\}[\s\S]*?<div style=\{\{ minWidth: 0, padding: `0 \$\{CHAT_COLUMN_PADDING\}px` \}\}>/);

  // The minimap's room stays while it hides, so the box does not depend on
  // whether the transcript scrolls yet: a short session's column sat 18px
  // right of the composer's.
  assert.match(chatWindow, /\{isMobile \? null : <div aria-hidden="true" style=\{\{ width: CHAT_MINIMAP_WIDTH, flexShrink: 0 \}\} \/>\}/);

  // ChatWindow measures that gutter onto its root, an ancestor of the composer.
  assert.match(chatWindow, /<div\s+ref=\{chatRootRef\}\s+className="chat-content /);
  assert.match(chatWindow, /observer\.observe\(container\);/);
  assert.match(chatWindow, /const next = `\$\{Math\.max\(0, border - content\)\}px`;/);
  assert.match(chatWindow, /root\.style\.setProperty\("--chat-scrollbar", next\);/);
  assert.match(chatWindow, /root\.style\.removeProperty\("--chat-scrollbar"\);/);

  // The composer's right padding is the transcript's whole right side: its
  // padding, the minimap on a desktop, and the gutter. Without the gutter its
  // column sat half a scrollbar right of the transcript's, or a whole one past
  // its right edge once the window is narrower than the column's max width.
  const padding = chatInput.match(/paddingRight: compact \? 0 : `calc\(\$\{isMobile \? (\d+) : (\d+)\}px \+ var\(--chat-scrollbar, 0px\)\)`/);
  assert.ok(padding, "the composer's right padding adds --chat-scrollbar");
  assert.equal(Number(padding[1]), constant("CHAT_COLUMN_PADDING"));
  assert.equal(Number(padding[2]), constant("CHAT_COLUMN_PADDING") + constant("CHAT_MINIMAP_WIDTH"));
  assert.match(chatInput, /padding: compact \? 0 : "0 16px 8px",/);

  // The scroll-to-bottom button centres over the same column.
  assert.match(chatWindow, /right: `calc\(\$\{isMobile \? 0 : CHAT_MINIMAP_WIDTH\}px \+ var\(--chat-scrollbar, 0px\)\)`,\s*display: "flex",\s*justifyContent: "center",/);
});

test("the minimap's rail runs the chat's full height, beside the composer too (#2088)", () => {
  // On the chat's root, not in the transcript's row: it reached only down to
  // the composer, and the room the composer keeps beside it was empty.
  assert.match(chatWindow, /const showsMinimapRail = !isMobile && !isEmptyNew;/);
  assert.match(chatWindow, /\{showsMinimapRail && \(\s*<div style=\{\{ position: "absolute", top: 0, right: 0, bottom: 0, display: "flex", width: CHAT_MINIMAP_WIDTH \}\}>\s*\{pendingScrollRestore \? null : \(\s*<ChatMinimap/);
  // An extension's status shelf spans the chat's width: it stops at the rail.
  assert.match(chatWindow, /marginRight: showsMinimapRail \? CHAT_MINIMAP_WIDTH : 0 \}\}>\s*<ExtensionStatusBar/);
});

test("continue task stays above the composer outside the scrolling transcript", () => {
  const transcriptEnd = chatWindow.indexOf("ref={promptAnchorSpacerRef}");
  const jump = chatWindow.indexOf("onClick={scrollToLatest}");
  const resume = chatWindow.indexOf('t("chat.resumeTurn")');
  const composer = chatWindow.indexOf("{chatInputElement}");
  assert.ok(transcriptEnd >= 0 && transcriptEnd < jump && jump < resume && resume < composer);
});
