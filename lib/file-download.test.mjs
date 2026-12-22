import assert from "node:assert/strict";
import test from "node:test";

import { downloadFileInPage, handleDownloadLinkClick, isFileDownloadHref } from "./file-download.ts";

const ORIGIN = "https://pi.example";
const FILE_URL = "/api/files/a/b.txt?type=download";
const SIGNED_FILE_URL = "/api/files/a/b.txt?type=download&pi_dl_token=testtoken";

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

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    json: async () => data,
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

test("downloadFileInPage asks the gate for a signed URL and navigates to it", async () => {
  const browser = stubBrowser();
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return jsonResponse({ url: SIGNED_FILE_URL, expires: 300 });
  };
  try {
    await downloadFileInPage(FILE_URL, "b.txt");
    assert.deepEqual(requests, [{
      url: "/__auth/download-token?uri=%2Fapi%2Ffiles%2Fa%2Fb.txt%3Ftype%3Ddownload",
      init: { credentials: "same-origin", headers: { Accept: "application/json" } },
    }]);
    assert.equal(browser.link.href, SIGNED_FILE_URL);
    assert.equal(browser.link.download, "");
    assert.equal(browser.calls.clicked.length, 1);
    assert.deepEqual(browser.calls.revoked, []);
  } finally {
    browser.restore();
  }
});

test("downloadFileInPage falls back to an in-page blob download when the gate has no token endpoint", async () => {
  const browser = stubBrowser();
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    if (url.startsWith("/__auth/download-token")) return { ok: false, status: 404, redirected: false };
    return { ok: true, status: 200, redirected: false, url: `${ORIGIN}${url}`, blob: async () => new Blob(["data"]) };
  };
  try {
    await downloadFileInPage(FILE_URL, "b.txt");
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1], { url: FILE_URL, init: { credentials: "same-origin" } });
    assert.equal(browser.link.href, "blob:test");
    assert.equal(browser.link.download, "b.txt");
    assert.equal(browser.calls.clicked.length, 1);
    assert.deepEqual(browser.calls.revoked, ["blob:test"]);
  } finally {
    browser.restore();
  }
});

test("downloadFileInPage refuses a failed or redirected blob fallback instead of saving it", async () => {
  const browser = stubBrowser();
  try {
    globalThis.fetch = async (url) => {
      if (url.startsWith("/__auth/download-token")) return { ok: false, status: 404, redirected: false };
      return { ok: false, status: 401, redirected: false, url: `${ORIGIN}/api/files/x`, blob: async () => new Blob(["login"]) };
    };
    await assert.rejects(() => downloadFileInPage("/api/files/x?type=download"), /HTTP 401/);
    globalThis.fetch = async (url) => {
      if (url.startsWith("/__auth/download-token")) return { ok: false, status: 404, redirected: false };
      return { ok: true, status: 200, redirected: true, url: `${ORIGIN}/login`, blob: async () => new Blob(["<html>"]) };
    };
    await assert.rejects(() => downloadFileInPage("/api/files/x?type=download"), /redirected/);
    assert.equal(browser.calls.clicked.length, 0);
  } finally {
    browser.restore();
  }
});

test("downloadFileInPage ignores a non-JSON or foreign signed response and falls back", async () => {
  const browser = stubBrowser();
  try {
    globalThis.fetch = async (url) => {
      if (url.startsWith("/__auth/download-token")) return { ok: true, status: 200, redirected: false, json: async () => { throw new SyntaxError("html"); } };
      return { ok: true, status: 200, redirected: false, url: `${ORIGIN}${url}`, blob: async () => new Blob(["data"]) };
    };
    await downloadFileInPage(FILE_URL, "b.txt");
    assert.equal(browser.link.href, "blob:test");
    globalThis.fetch = async (url) => {
      if (url.startsWith("/__auth/download-token")) return jsonResponse({ url: "https://other.example/file" });
      return { ok: true, status: 200, redirected: false, url: `${ORIGIN}${url}`, blob: async () => new Blob(["data"]) };
    };
    await downloadFileInPage(FILE_URL, "b.txt");
    assert.equal(browser.link.href, "blob:test");
  } finally {
    browser.restore();
  }
});

test("handleDownloadLinkClick intercepts plain clicks and leaves modified clicks alone", async () => {
  const browser = stubBrowser();
  globalThis.fetch = async (url) => {
    if (url.startsWith("/__auth/download-token")) return jsonResponse({ url: SIGNED_FILE_URL });
    return { ok: true, status: 200, redirected: false, url: `${ORIGIN}${url}`, blob: async () => new Blob(["data"]) };
  };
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
    handleDownloadLinkClick(plain, FILE_URL, "b.txt");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(plain.calls.prevented, 1);
    assert.equal(browser.calls.clicked.length, 1);
    assert.equal(browser.link.href, SIGNED_FILE_URL);

    for (const overrides of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
      const modified = event(overrides);
      handleDownloadLinkClick(modified, FILE_URL);
      assert.equal(modified.calls.prevented, 0);
    }
    assert.equal(browser.calls.clicked.length, 1);
  } finally {
    browser.restore();
  }
});
