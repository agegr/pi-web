import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  closesOnOutsidePress,
  createTopPanelEscapeListener,
  isPressOutside,
  shouldCloseTopPanelOnEscape,
} from "./top-panel-dismiss.ts";

const shellSource = readFileSync(new URL("../components/AppShell.tsx", import.meta.url), "utf8");
const agentsSource = readFileSync(new URL("../components/AgentSessionPanel.tsx", import.meta.url), "utf8");
const branchSource = readFileSync(new URL("../components/BranchNavigator.tsx", import.meta.url), "utf8");

test("a press outside the top bar closes every panel but Debug", () => {
  for (const panel of ["agents", "branches", "system", "tools", "session"]) {
    assert.equal(closesOnOutsidePress(panel), true, panel);
  }
  assert.equal(closesOnOutsidePress("debug"), false, "it is there to watch the chat while it is used");
});

test("the bar's buttons and the open panel are inside, the rest of the page is not", () => {
  const bar = new EventTarget();
  const press = (...path) => ({ composedPath: () => path });
  assert.equal(isPressOutside(press(new EventTarget(), bar, new EventTarget()), bar), false);
  assert.equal(isPressOutside(press(new EventTarget()), bar), true);
  assert.equal(isPressOutside(press(new EventTarget()), null), false, "no bar on the page");
});

test("Escape closes the panel only when nothing nearer took it and no dialog is open", () => {
  const key = (extra = {}) => ({ key: "Escape", defaultPrevented: false, isComposing: false, keyCode: 27, ...extra });
  assert.equal(shouldCloseTopPanelOnEscape(key(), false), true);
  assert.equal(shouldCloseTopPanelOnEscape(key({ defaultPrevented: true }), false), false, "a menu or ChatInput's Stop took it");
  // React's handlers run from `document`, before the panel's listener: one that only stopped it
  // (the sidebar's session search clearing itself) still took it.
  assert.equal(shouldCloseTopPanelOnEscape(key({ cancelBubble: true }), false), false, "a nearer handler stopped it");
  assert.equal(shouldCloseTopPanelOnEscape(key({ isComposing: true }), false), false);
  assert.equal(shouldCloseTopPanelOnEscape(key({ keyCode: 229 }), false), false, "Safari's IME Escape");
  assert.equal(shouldCloseTopPanelOnEscape(key(), true), false, "Settings or a dialog is above");
  assert.equal(shouldCloseTopPanelOnEscape(key({ key: "Enter" }), false), false);
});

test("the Escape that closes the panel says whether focus was inside it", () => {
  const element = (name) => ({ name });
  const copyButton = element("copy");
  const composer = element("composer");
  const bar = { contains: (other) => other === copyButton };
  const doc = { activeElement: copyButton, dialog: null, querySelector: (selector) => (selector === '[aria-modal="true"]' ? doc.dialog : null) };
  const closes = [];
  const listener = createTopPanelEscapeListener(doc, () => bar, (restoreFocus) => closes.push(restoreFocus));
  const escape = (extra = {}) => {
    const event = { key: "Escape", defaultPrevented: false, cancelBubble: false, isComposing: false, keyCode: 27, ...extra };
    event.preventDefault = () => { event.defaultPrevented = true; };
    listener(event);
    return event;
  };

  assert.equal(escape().defaultPrevented, true, "taken, so the window's Stop skips it");
  doc.activeElement = composer;
  escape();
  doc.activeElement = null;
  escape();
  assert.deepEqual(closes, [true, false, false], "only focus inside the panel goes back to its button");

  doc.dialog = element("settings");
  assert.equal(escape().defaultPrevented, false, "a dialog above keeps it");
  doc.dialog = null;
  escape({ cancelBubble: true });
  escape({ key: "Enter" });
  assert.equal(closes.length, 3);

  // Before the bar is there, nothing is inside it.
  const early = [];
  doc.activeElement = copyButton;
  createTopPanelEscapeListener(doc, () => null, (restoreFocus) => early.push(restoreFocus))({ key: "Escape", defaultPrevented: false, preventDefault() {} });
  assert.deepEqual(early, [false]);
});

test("every panel's button can be found to give it focus back", () => {
  for (const panel of ["agents", "branches", "system", "tools", "session", "debug"]) {
    assert.ok(shellSource.includes(`data-top-panel-button="${panel}"`), panel);
  }
  assert.ok(branchSource.includes('data-top-panel-button="branches"'), "the desktop's branch button is BranchNavigator's own");
});

test("the Agents strip keeps its room under the open switcher, so the closing press lands where it was aimed", () => {
  assert.match(shellSource, /<div ref=\{agentStripRef\} style=\{\{ visibility: activeTopPanel === "agents" \? "hidden" : undefined \}\}>\s*<AgentMiniStrip/);
  assert.doesNotMatch(shellSource, /activeTopPanel !== "agents" && \(\s*<AgentMiniStrip/);
});

test("Escape in the Agents switcher's search clears it before it closes the switcher", () => {
  const search = agentsSource.slice(agentsSource.indexOf('type="search"'), agentsSource.indexOf('placeholder={t("agentSwitcher.search")}'));
  assert.match(search, /event\.key !== "Escape" \|\| !query/);
  assert.match(search, /event\.stopPropagation\(\);\s*setQuery\(""\);/);
});
