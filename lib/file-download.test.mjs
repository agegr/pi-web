import assert from "node:assert/strict";
import test from "node:test";

import { downloadFileInPage, handleDownloadLinkClick, isFileDownloadHref } from "./file-download.ts";

const ORIGIN = "https://pi.example";

function stubBrowser() {
  const calls = { appended: [], clicked: [], revoked: [], timeouts: [] };
  const link = { href: "", download: "", rel: "", click: () => calls.clicked.push(link), remove: () => {} };
  const previous = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
    fetch: globalThis.fetch,
  };
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("window", {
    location: { href: `${ORIGIN}/`, origin: ORIGIN },
    setTimeout: (fn, ms) => { calls.timeouts.push(ms); fn(); },
  });
  define("document", {
    createElement: (tag) => { assert.equal(tag, "a"); return link; },
    body: { appendChild: (el) => calls.appended.push(el) },
  });
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = (url) => calls.revoked.push(url);
  return {
    calls,
    link,
    restore() {
      for (const [name, descriptor] of Object.entries({ window: previous.window, document: previous.document })) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
      URL.createObjectURL = previous.createObjectURL;
      URL.revokeObjectURL = previous.revokeObjectURL;
      globalThis.fetch = previous.fetch;
    },
  };
}

test("isFileDownloadHref only matches same-origin file download URLs", () => {
  const browser = stubBrowser();
  try {
    assert.equal(isFileDownloadHref("/api/files/a/b.txt?type=download"), true);
    assert.equal(isFileDownloadHref(`${ORIGIN}/api/files/a/b.txt?type=download`), true);
    assert.equal(isFileDownloadHref("/api/files/a/b.txt?type=read"), false);
    assert.equal(isFileDownloadHref("https://other.example/api/files/a?type=download"), false);
    assert.equal(isFileDownloadHref(undefined), false);
  } finally {
    browser.restore();
  }
});

test("downloadFileInPage fetches with same-origin credentials and saves a Blob URL", async () => {
  const browser = stubBrowser();
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200, redirected: false, url: `${ORIGIN}${url}`, blob: async () => new Blob(["data"]) };
  };
  try {
    await downloadFileInPage("/api/files/a/b.txt?type=download", "b.txt");
    assert.deepEqual(requests, [{ url: "/api/files/a/b.txt?type=download", init: { credentials: "same-origin" } }]);
    assert.equal(browser.link.href, "blob:test");
    assert.equal(browser.link.download, "b.txt");
    assert.equal(browser.calls.clicked.length, 1);
    assert.deepEqual(browser.calls.revoked, ["blob:test"]);
  } finally {
    browser.restore();
  }
});

test("downloadFileInPage refuses a failed or redirected response instead of saving it", async () => {
  const browser = stubBrowser();
  try {
    globalThis.fetch = async () => ({ ok: false, status: 401, redirected: false, url: `${ORIGIN}/api/files/x`, blob: async () => new Blob(["login"]) });
    await assert.rejects(() => downloadFileInPage("/api/files/x?type=download"), /HTTP 401/);
    globalThis.fetch = async () => ({ ok: true, status: 200, redirected: true, url: `${ORIGIN}/login`, blob: async () => new Blob(["<html>"]) });
    await assert.rejects(() => downloadFileInPage("/api/files/x?type=download"), /redirected/);
    assert.equal(browser.calls.clicked.length, 0);
  } finally {
    browser.restore();
  }
});

test("handleDownloadLinkClick intercepts plain clicks and leaves modified clicks alone", async () => {
  const browser = stubBrowser();
  globalThis.fetch = async () => ({ ok: true, status: 200, redirected: false, url: `${ORIGIN}/api/files/x?type=download`, blob: async () => new Blob(["data"]) });
  const event = (overrides = {}) => {
    const calls = { prevented: 0 };
    return {
      calls,
      defaultPrevented: false,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      preventDefault: () => { calls.prevented += 1; },
      ...overrides,
    };
  };
  try {
    const plain = event();
    handleDownloadLinkClick(plain, "/api/files/x?type=download", "x");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(plain.calls.prevented, 1);
    assert.equal(browser.calls.clicked.length, 1);

    for (const overrides of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      const modified = event(overrides);
      handleDownloadLinkClick(modified, "/api/files/x?type=download");
      assert.equal(modified.calls.prevented, 0);
    }
    assert.equal(browser.calls.clicked.length, 1);
  } finally {
    browser.restore();
  }
});
