import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { shouldUseVisualViewportHeight, workAreaViewportHeight } = await jiti.import("./useViewportHeight.ts");

test("uses the visual viewport for a focused editor when the keyboard shrinks it", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 510,
    viewportScale: 1,
  }), true);
});

test("does not keep the keyboard height after the visual viewport restores", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 844,
    viewportScale: 1,
  }), false);
});

test("restores the dynamic height as soon as the editor loses focus", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: false,
    innerHeight: 844,
    viewportHeight: 510,
    viewportScale: 1,
  }), false);
});

test("does not mistake pinch zoom for an open keyboard", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 422,
    viewportScale: 2,
  }), false);
});

test("keeps the dynamic viewport height when the visual viewport is not reduced", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 844,
    viewportScale: 1,
  }), false);
});

// iOS auto-zooms the page when a < 16px editable takes focus, and a user pinch
// zooms it too. The composer must still follow the keyboard in those cases.
test("detects the keyboard while the page is zoomed", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 350,
    viewportScale: 1.3,
  }), true);
});

test("ignores the Safari toolbar shift while an editor is focused", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 806,
    viewportScale: 1,
  }), false);
});

test("falls back to an unscaled comparison for a missing scale", () => {
  assert.equal(shouldUseVisualViewportHeight({
    hasFocusedEditable: true,
    innerHeight: 844,
    viewportHeight: 510,
    viewportScale: 0,
  }), true);
});

// The window's box and its screen's work area, in CSS pixels. macOS clamps a
// window to the work area (menu bar 25px, dock to 842), so nothing is hidden.
const insideWorkArea = {
  innerHeight: 513,
  outerHeight: 600,
  outerWidth: 1000,
  screenX: 100,
  screenY: 242,
  availTop: 25,
  availLeft: 0,
  availHeight: 817,
  availWidth: 1440,
};

test("keeps the window's own height when the work area holds it", () => {
  assert.equal(workAreaViewportHeight(insideWorkArea), 513);
});

// Windows lets a window hang over the taskbar: the shell filled the window's
// inner height, so its bottom bar (the extension status shelf, the sidebar's
// Models / Skills / Settings row) ended up behind the taskbar (#2277).
test("caps the shell to the work area when the window hangs over the taskbar", () => {
  assert.equal(workAreaViewportHeight({
    innerHeight: 972,
    outerHeight: 1072,
    outerWidth: 1912,
    screenX: 4,
    screenY: 4,
    availTop: 0,
    availLeft: 0,
    availHeight: 1032,
    availWidth: 1920,
  }), 928, "44px of the window sit behind a 48px taskbar");
});

test("leaves phones, fullscreen and chromeless windows alone", () => {
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, innerHeight: 844, outerHeight: 844 }), 844);
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, outerHeight: undefined }), 513);
});

test("leaves a window on another display alone", () => {
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, screenX: 1600 }), 513);
});

test("leaves a difference too large for a taskbar alone", () => {
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, availTop: 0, availHeight: 400 }), 513);
});

test("leaves a window hanging over the top of the work area alone", () => {
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, screenY: -40 }), 513);
});

test("clamps a window whose bottom is off the screen", () => {
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, screenY: 400 }), 355);
});

test("leaves missing screen metrics alone", () => {
  assert.equal(workAreaViewportHeight({ innerHeight: 513 }), 513);
  assert.equal(workAreaViewportHeight({ ...insideWorkArea, availHeight: undefined }), 513);
});
