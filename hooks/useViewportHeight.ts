"use client";

import { useEffect } from "react";

interface ViewportHeightState {
  hasFocusedEditable: boolean;
  innerHeight: number;
  viewportHeight: number;
  viewportScale: number;
}

/** The window's box and its screen's work area, in CSS pixels. */
export interface WorkAreaState {
  innerHeight: number;
  outerHeight?: number;
  outerWidth?: number;
  screenX?: number;
  screenY?: number;
  availTop?: number;
  availLeft?: number;
  availHeight?: number;
  availWidth?: number;
}

/**
 * The deepest a taskbar, dock or panel can cover a window's bottom edge. A
 * larger difference is not one: page zoom, another display's origin or a
 * half-off-screen window reports numbers that do not describe this window's
 * bottom edge, so those are left alone.
 */
export const WORK_AREA_MAX_HIDDEN_PX = 160;

function finite(value: number | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The part of the window's viewport the screen's work area shows.
 *
 * A window may hang over the taskbar: Windows lets one be sized or placed past
 * the work area, and a maximized window sits under an auto-hiding taskbar while
 * it is up. The page still fills the window's inner height, so the shell's
 * bottom — the extension status shelf, the sidebar's Models / Skills / Settings
 * row, the minimap's lock — ends up behind the taskbar (#2277). Capping the
 * shell to the work area keeps that bar on screen; the height is the window's
 * own when nothing covers it.
 *
 * `screenX`/`screenY` count from the primary display's origin while the
 * `avail*` values belong to the screen the window is on, so the window's centre
 * has to fall inside that work area before the numbers are compared.
 */
export function workAreaViewportHeight({
  innerHeight,
  outerHeight,
  outerWidth,
  screenX,
  screenY,
  availTop,
  availLeft,
  availHeight,
  availWidth,
}: WorkAreaState): number {
  const height = Number.isFinite(innerHeight) && innerHeight > 0 ? innerHeight : 0;
  if (height === 0) return height;
  // Without window chrome (phones, fullscreen, an embedded webview) the
  // window's outer box says nothing about where its bottom edge lies.
  if (!finite(outerHeight) || outerHeight <= height) return height;
  if (!finite(availTop) || !finite(availLeft) || !finite(availHeight) || !finite(availWidth)) return height;
  if (availHeight <= 0 || availWidth <= 0) return height;
  if (finite(screenX) && finite(outerWidth) && outerWidth > 0) {
    const centerX = screenX + outerWidth / 2;
    if (centerX < availLeft || centerX > availLeft + availWidth) return height;
  }
  if (!finite(screenY)) return height;
  // The browser draws its chrome at the top: the viewport's top is the outer
  // window's top plus the height that chrome takes.
  const clientTop = screenY + (outerHeight - height);
  const visible = availTop + availHeight - clientTop;
  if (visible <= 0 || visible >= height) return height;
  if (height - visible > WORK_AREA_MAX_HIDDEN_PX) return height;
  return Math.floor(visible);
}

/**
 * Smallest visual-viewport shrink that can only come from the on-screen
 * keyboard. Safari toolbar and safe-area changes stay well below this, so a
 * focused editor is not mistaken for an open keyboard while the page scrolls.
 */
export const KEYBOARD_MIN_HEIGHT_PX = 60;

/**
 * Page zoom shrinks the visual viewport to `innerHeight / scale` on its own.
 * Comparing the raw `innerHeight` reports a keyboard for every zoomed page and
 * makes iOS auto-zoom (or a user pinch) skip the resize, which leaves the
 * composer behind the real keyboard. Compare against the zoomed height instead.
 */
export function shouldUseVisualViewportHeight({
  hasFocusedEditable,
  innerHeight,
  viewportHeight,
  viewportScale,
}: ViewportHeightState): boolean {
  if (!hasFocusedEditable) return false;
  const scale = viewportScale > 0 ? viewportScale : 1;
  return innerHeight / scale - viewportHeight > KEYBOARD_MIN_HEIGHT_PX;
}

function hasFocusedEditableElement(): boolean {
  const activeElement = document.activeElement;
  if (!(activeElement instanceof HTMLElement)) return false;

  return activeElement.isContentEditable
    || activeElement.tagName === "INPUT"
    || activeElement.tagName === "SELECT"
    || activeElement.tagName === "TEXTAREA";
}

// WebKit reports the shrunken visual viewport only once the keyboard animation
// finishes (bugs.webkit.org 265578), and an IME candidate bar can resize the
// keyboard without any visualViewport event at all. Re-read the geometry for a
// short while after every trigger so the layout lands on the value WebKit
// settles on instead of the mid-animation one.
const SETTLE_DELAYS_MS = [48, 120, 240, 420, 720];

/**
 * Keep the app height aligned with the visual viewport while a mobile keyboard
 * is open. iOS standalone PWAs can leave 100dvh at the layout viewport height,
 * which puts the composer behind the keyboard, and may scroll the page itself.
 *
 * The root keeps the document's scroll lock at 100%, so a page left shifted
 * there is put back as before. Only a zoomed-in page is left alone: it pans its
 * visual viewport, which a root lock can hold back (Safari), so the lock is
 * released for exactly that state (`html[data-zoomed]`).
 */
export function useViewportHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;

    const root = document.documentElement;
    let frameId: number | null = null;
    const settleTimers = new Set<number>();
    let settleChainRunning = false;

    const update = () => {
      frameId = null;
      const keyboardOpen = shouldUseVisualViewportHeight({
        hasFocusedEditable: hasFocusedEditableElement(),
        innerHeight: window.innerHeight,
        viewportHeight: viewport.height,
        viewportScale: viewport.scale,
      });
      // The window can hang over the screen's taskbar (#2277): the work area is
      // what the screen shows, and the shell never grows past it either.
      // `availTop`/`availLeft` are in CSSOM View but missing from lib.dom.
      const screenInsets = (window.screen ?? {}) as Screen & { availTop?: number; availLeft?: number };
      const workAreaHeight = workAreaViewportHeight({
        innerHeight: window.innerHeight,
        outerHeight: window.outerHeight,
        outerWidth: window.outerWidth,
        screenX: window.screenX,
        screenY: window.screenY,
        availTop: screenInsets.availTop,
        availLeft: screenInsets.availLeft,
        availHeight: window.screen?.availHeight,
        availWidth: window.screen?.availWidth,
      });
      const shellHeight = keyboardOpen
        ? Math.min(viewport.height, workAreaHeight)
        : workAreaHeight < window.innerHeight ? workAreaHeight : null;
      if (shellHeight !== null) {
        root.style.setProperty("--app-viewport-height", `${shellHeight}px`);
      } else {
        root.style.removeProperty("--app-viewport-height");
      }
      if (keyboardOpen) {
        // CSS collapses secondary composer chrome while typing so the few
        // hundred pixels above the keyboard go to the conversation.
        root.dataset.keyboardOpen = "true";
      } else {
        delete root.dataset.keyboardOpen;
      }

      // Only a zoomed-in page may pan at the document level, and the root lock
      // it needs released exists for that state alone. A zoomed-out page has no
      // pan, so it keeps the lock too.
      const isUnscaled = Math.abs(viewport.scale - 1) < 0.01;
      const isZoomedIn = !isUnscaled && viewport.scale > 1;
      if (isZoomedIn) root.dataset.zoomed = "true";
      else delete root.dataset.zoomed;

      // Unzoomed pages keep the behavior they had before pinch-zoom support:
      // WebKit can leave a shift after the keyboard animation that the clamped
      // layout does not take back by itself.
      const pageWasShifted = window.scrollX !== 0 || window.scrollY !== 0;
      if (pageWasShifted && isUnscaled) {
        window.scrollTo(0, 0);
      }
    };

    // WebKit can dispatch the resize event before visualViewport.height has
    // settled, especially when an installed PWA dismisses the keyboard. Reading
    // it on the next animation frame prevents the keyboard-height CSS value
    // from remaining after the keyboard has closed.
    const scheduleFrame = () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      frameId = window.requestAnimationFrame(update);
    };

    // One chain at a time: a keystroke arriving mid-chain must not restart it,
    // or continuous typing would keep pushing the last re-read into the future.
    const runSettleChain = () => {
      if (settleChainRunning) return;
      settleChainRunning = true;
      let index = 0;
      const step = () => {
        if (index >= SETTLE_DELAYS_MS.length) {
          settleChainRunning = false;
          return;
        }
        const delay = SETTLE_DELAYS_MS[index++];
        const timer = window.setTimeout(() => {
          settleTimers.delete(timer);
          update();
          step();
        }, delay);
        settleTimers.add(timer);
      };
      step();
    };

    const scheduleUpdate = () => {
      scheduleFrame();
      runSettleChain();
    };

    // IME candidate bars resize the keyboard without a visualViewport event.
    const onEditableActivity = () => {
      if (!hasFocusedEditableElement()) return;
      scheduleUpdate();
    };

    scheduleUpdate();
    viewport.addEventListener("resize", scheduleUpdate);
    viewport.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    window.addEventListener("focusin", scheduleUpdate);
    window.addEventListener("focusout", scheduleUpdate);
    window.addEventListener("pageshow", scheduleUpdate);
    document.addEventListener("compositionstart", onEditableActivity);
    document.addEventListener("compositionupdate", onEditableActivity);
    document.addEventListener("compositionend", onEditableActivity);
    document.addEventListener("input", onEditableActivity);
    document.addEventListener("keyup", onEditableActivity);

    return () => {
      viewport.removeEventListener("resize", scheduleUpdate);
      viewport.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
      window.removeEventListener("focusin", scheduleUpdate);
      window.removeEventListener("focusout", scheduleUpdate);
      window.removeEventListener("pageshow", scheduleUpdate);
      document.removeEventListener("compositionstart", onEditableActivity);
      document.removeEventListener("compositionupdate", onEditableActivity);
      document.removeEventListener("compositionend", onEditableActivity);
      document.removeEventListener("input", onEditableActivity);
      document.removeEventListener("keyup", onEditableActivity);
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      for (const timer of settleTimers) window.clearTimeout(timer);
      settleTimers.clear();
      root.style.removeProperty("--app-viewport-height");
      delete root.dataset.keyboardOpen;
      delete root.dataset.zoomed;
    };
  }, []);
}
