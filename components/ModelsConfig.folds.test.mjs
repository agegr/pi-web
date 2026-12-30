import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createJiti } from "jiti";

const noop = () => {};

class DomNode {
  constructor(tagName, ownerDocument) {
    Object.assign(this, {
      nodeType: 1,
      nodeName: tagName,
      tagName,
      ownerDocument,
      namespaceURI: "http://www.w3.org/1999/xhtml",
      childNodes: [],
      parentNode: null,
      attributes: {},
      listeners: {},
      dataset: {},
      classList: { add: noop, remove: noop, toggle: noop },
      style: { setProperty: noop, removeProperty: noop },
      isConnected: true,
    });
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get options() { return this.childNodes.filter((child) => child.tagName === "OPTION"); }
  set textContent(value) {
    this.childNodes = value === null || value === undefined || value === ""
      ? []
      : [{ nodeType: 3, nodeValue: String(value), parentNode: this }];
  }
  get text() {
    return this.childNodes
      .map((child) => child.nodeType === 3 ? child.nodeValue : child.text ?? "")
      .join("");
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(type, fn) { (this.listeners[type] ??= new Set()).add(fn); }
  removeEventListener(type, fn) { this.listeners[type]?.delete(fn); }
  contains(other) {
    for (let current = other; current; current = current.parentNode) {
      if (current === this) return true;
    }
    return false;
  }
  focus() { this.ownerDocument.activeElement = this; }
  scrollIntoView() {}
  insertBefore(child, before) {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
    return child;
  }
  appendChild(child) { return this.insertBefore(child, null); }
  removeChild(child) {
    child.parentNode = null;
    const at = this.childNodes.indexOf(child);
    if (at >= 0) this.childNodes.splice(at, 1);
    return child;
  }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.childNodes) {
      const hit = child.find?.(predicate);
      if (hit) return hit;
    }
    return null;
  }
  findAll(predicate, results = []) {
    if (predicate(this)) results.push(this);
    for (const child of this.childNodes) child.findAll?.(predicate, results);
    return results;
  }
}

const storageMap = new Map();
const fakeLocalStorage = {
  getItem: (key) => storageMap.has(key) ? storageMap.get(key) : null,
  setItem: (key, value) => { storageMap.set(key, String(value)); },
  removeItem: (key) => { storageMap.delete(key); },
  clear: () => { storageMap.clear(); },
};

const panelDocument = {
  nodeType: 9,
  activeElement: null,
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => new DomNode(tag.toUpperCase(), panelDocument),
  createElementNS: (_ns, tag) => new DomNode(tag.toUpperCase(), panelDocument),
  createTextNode: (text) => ({ nodeType: 3, nodeValue: text, parentNode: null }),
  querySelector: () => null,
};
panelDocument.documentElement = panelDocument.createElement("html");
panelDocument.body = panelDocument.createElement("body");
panelDocument.activeElement = panelDocument.body;

const panelWindow = {
  event: undefined,
  document: panelDocument,
  screen: {},
  navigator: { userAgent: "Node", languages: ["en"], onLine: true },
  localStorage: fakeLocalStorage,
  HTMLIFrameElement: class {},
  matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
  addEventListener: noop,
  removeEventListener: noop,
  setTimeout,
  clearTimeout,
};
panelDocument.defaultView = panelWindow;

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.document = panelDocument;
globalThis.window = panelWindow;
globalThis.localStorage = fakeLocalStorage;
Object.defineProperty(globalThis, "navigator", { configurable: true, value: panelWindow.navigator });
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "" });
globalThis.IntersectionObserver = class { observe() {} disconnect() {} };
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { createRoot } = await jiti.import("react-dom/client");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { loadFoldedProviders, saveProviderFolded } = await jiti.import("@/lib/provider-folds");
const { ModelsConfig } = await jiti.import("./ModelsConfig.tsx");

function propsOf(node) {
  const key = Object.keys(node).find((name) => name.startsWith("__reactProps$"));
  assert.ok(key, `missing React props on <${node.tagName}>`);
  return node[key];
}

async function mountModelsConfig(t, {
  initialConfig,
  oauthProviders = [],
  apiKeyProviders = [],
  enabledProviders = [],
  failSave = false,
}) {
  let diskConfig = structuredClone(initialConfig);
  let nextSaveFails = failSave;

  t.mock.method(globalThis, "fetch", async (url, init) => {
    const path = String(url);
    const method = init?.method ?? "GET";
    if (path === "/api/models-config" && method === "GET") {
      return Response.json(diskConfig);
    }
    if (path === "/api/models-config" && method === "PUT") {
      if (nextSaveFails) return Response.json({ error: "Write refused" }, { status: 500 });
      diskConfig = JSON.parse(init.body);
      return Response.json({ success: true });
    }
    if (path === "/api/auth/providers") {
      return Response.json({ oauthProviders, apiKeyProviders, providerNames: {} });
    }
    if (path.startsWith("/api/models/enabled")) {
      return Response.json({
        allEnabled: true,
        editable: true,
        settingsPath: "~/.pi/agent/settings.json",
        enabledTotal: 0,
        availableTotal: 0,
        stalePatterns: [],
        providers: enabledProviders,
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${path}`);
  });

  const host = panelDocument.createElement("div");
  const root = createRoot(host);
  await React.act(async () => {
    root.render(React.createElement(React.StrictMode, null,
      React.createElement(I18nProvider, null,
        React.createElement(ModelsConfig, { embedded: true, onClose: noop }),
      ),
    ));
  });
  await React.act(async () => { await setImmediate(); });

  let mounted = true;
  const unmount = async () => {
    if (!mounted) return;
    mounted = false;
    await React.act(async () => { root.unmount(); });
    await setImmediate();
  };
  t.after(unmount);

  const findButton = (predicate, description) => {
    const node = host.find((el) => el.tagName === "BUTTON" && predicate(el));
    assert.ok(node, `Button not found: ${description}`);
    return node;
  };

  return {
    host,
    unmount,
    setSaveFailure(value) { nextSaveFails = value; },
    isOpenInSidebar(label) {
      const btn = findButton(
        (el) => el.attributes.class === "models-sidebar-provider-toggle"
          && (el.attributes["aria-label"] === `Collapse: ${label}` || el.attributes["aria-label"] === `Expand: ${label}`),
        `fold toggle for ${label}`,
      );
      return btn.attributes["aria-expanded"] === "true";
    },
    async toggleFold(label) {
      const btn = findButton(
        (el) => el.attributes.class === "models-sidebar-provider-toggle"
          && (el.attributes["aria-label"] === `Collapse: ${label}` || el.attributes["aria-label"] === `Expand: ${label}`),
        `fold toggle for ${label}`,
      );
      await React.act(async () => { propsOf(btn).onClick({ preventDefault: noop, stopPropagation: noop }); });
    },
    async selectSidebarRow(label) {
      const btn = findButton(
        (el) => el.text === label || el.attributes.class?.includes("models-sidebar-provider-item") && el.text.startsWith(label),
        `sidebar row ${label}`,
      );
      await React.act(async () => { propsOf(btn).onClick({ preventDefault: noop, stopPropagation: noop }); });
    },
    async typeProviderId(value) {
      const input = host.find((el) => el.tagName === "INPUT" && el.attributes.placeholder === "provider-id");
      assert.ok(input, "Provider ID input not found");
      await React.act(async () => { propsOf(input).onChange({ target: { value } }); });
    },
    async typeBaseUrl(value) {
      const input = host.find((el) => el.tagName === "INPUT" && el.attributes.placeholder === "https://api.example.com/v1");
      assert.ok(input, "Base URL input not found");
      await React.act(async () => { propsOf(input).onChange({ target: { value } }); });
    },
    async clickRename() {
      const btn = findButton((el) => el.text === "Rename", "Rename");
      await React.act(async () => { propsOf(btn).onClick({ preventDefault: noop, stopPropagation: noop }); });
    },
    async clickDelete() {
      const btn = findButton((el) => el.text === "Delete", "Delete");
      await React.act(async () => { propsOf(btn).onClick({ preventDefault: noop, stopPropagation: noop }); });
    },
    async addCustomProvider() {
      const addBtn = findButton((el) => el.text === "Add provider", "Add provider");
      await React.act(async () => { propsOf(addBtn).onClick({ preventDefault: noop, stopPropagation: noop }); });
      const customCard = findButton((el) => el.text.includes("OpenAI / Anthropic compatible"), "Custom provider card");
      await React.act(async () => { propsOf(customCard).onClick({ preventDefault: noop, stopPropagation: noop }); });
    },
    async typeContextOverride(value) {
      const input = host.find((el) => el.tagName === "INPUT" && el.attributes.class === "model-context-input");
      assert.ok(input, "Context window override input not found");
      await React.act(async () => { propsOf(input).onChange({ target: { value } }); });
    },
    async clickSave() {
      const btn = findButton((el) => el.attributes.class?.includes("config-button-primary") && el.text === "Save", "Save");
      assert.equal(btn.attributes.disabled, undefined, "Save button should be enabled");
      await React.act(async () => { await propsOf(btn).onClick({ preventDefault: noop, stopPropagation: noop }); });
      await React.act(async () => { await setImmediate(); });
    },
  };
}

test("renaming a folded custom provider moves its fold in Settings and the selector on Save without leaking old ids", async (t) => {
  fakeLocalStorage.clear();
  saveProviderFolded("settings", "relay", true);
  saveProviderFolded("selector", "anthropic", true);
  saveProviderFolded("selector", "relay", true);

  const panel = await mountModelsConfig(t, {
    initialConfig: {
      providers: {
        relay: { baseUrl: "https://relay.invalid/v1", models: [{ id: "m1" }] },
        other: { baseUrl: "https://other.invalid/v1", models: [{ id: "m2" }] },
      },
    },
  });

  // `relay` opens selected by default without unfolding it.
  assert.equal(panel.isOpenInSidebar("relay"), false);

  await panel.typeProviderId("house");
  await panel.clickRename();
  assert.equal(panel.isOpenInSidebar("house"), false);

  // Also test a pending typed Provider ID applied directly by Save without clicking Rename.
  await panel.typeProviderId("gateway");
  await panel.clickSave();

  assert.deepEqual([...loadFoldedProviders("settings")].sort(), ["gateway"]);
  assert.deepEqual([...loadFoldedProviders("selector")].sort(), ["anthropic", "gateway"]);
});

test("discarding an unsaved rename or deletion leaves persisted Settings and selector folds untouched", async (t) => {
  fakeLocalStorage.clear();
  saveProviderFolded("settings", "relay", true);
  saveProviderFolded("settings", " doomed ", false);
  saveProviderFolded("settings", "doomed", true);
  saveProviderFolded("selector", "anthropic", true);
  saveProviderFolded("selector", "relay", true);
  saveProviderFolded("selector", "doomed", true);

  const panel = await mountModelsConfig(t, {
    initialConfig: {
      providers: {
        relay: { baseUrl: "https://relay.invalid/v1", models: [{ id: "m1" }] },
        doomed: { baseUrl: "https://doomed.invalid/v1", models: [{ id: "m2" }] },
        untouched: { baseUrl: "https://untouched.invalid/v1", models: [{ id: "m3" }] },
      },
    },
  });

  // Folding an unrenamed saved provider still saves immediately without needing Save.
  await panel.toggleFold("untouched");
  assert.deepEqual([...loadFoldedProviders("settings")].sort(), ["doomed", "relay", "untouched"]);

  // Draft rename `relay -> house`, plus a failed Save and a draft delete of folded `doomed`, then discard (unmount).
  await panel.typeProviderId("house");
  await panel.clickRename();
  await panel.selectSidebarRow("doomed");
  await panel.toggleFold("doomed");
  await panel.clickDelete();
  panel.setSaveFailure(true);
  await panel.clickSave();
  await panel.unmount();

  assert.deepEqual([...loadFoldedProviders("settings")].sort(), ["doomed", "relay", "untouched"]);
  assert.deepEqual([...loadFoldedProviders("selector")].sort(), ["anthropic", "doomed", "relay"]);
});

test("deleting a folded custom provider clears its fold, and a recreated provider with that id starts open", async (t) => {
  fakeLocalStorage.clear();
  saveProviderFolded("settings", "relay", true);
  saveProviderFolded("selector", "anthropic", true);
  saveProviderFolded("selector", "relay", true);

  const first = await mountModelsConfig(t, {
    initialConfig: {
      providers: {
        relay: { baseUrl: "https://relay.invalid/v1", models: [{ id: "m1" }] },
      },
    },
  });
  await first.clickDelete();
  await first.clickSave();
  await first.unmount();

  assert.deepEqual([...loadFoldedProviders("settings")], []);
  assert.deepEqual([...loadFoldedProviders("selector")], ["anthropic"]);

  // Deleting and recreating under the same id in a single Save also clears the old selector fold.
  saveProviderFolded("settings", "relay", true);
  saveProviderFolded("selector", "relay", true);
  const second = await mountModelsConfig(t, {
    initialConfig: {
      providers: {
        relay: { baseUrl: "https://relay.invalid/v1", models: [{ id: "m1" }] },
      },
    },
  });
  await second.clickDelete();
  await second.addCustomProvider();
  await second.typeProviderId("relay");
  await second.clickRename();
  await second.typeBaseUrl("https://fresh.invalid/v1");
  assert.equal(second.isOpenInSidebar("relay"), true);
  await second.clickSave();

  assert.deepEqual([...loadFoldedProviders("settings")], []);
  assert.deepEqual([...loadFoldedProviders("selector")], ["anthropic"]);
});

test("swapping two custom providers swaps their folds, and managed context overrides keep built-in selector folds", async (t) => {
  fakeLocalStorage.clear();
  saveProviderFolded("settings", "alpha", true);
  saveProviderFolded("selector", "anthropic", true);
  saveProviderFolded("selector", "alpha", true);

  const panel = await mountModelsConfig(t, {
    initialConfig: {
      providers: {
        alpha: { baseUrl: "https://alpha.invalid/v1", models: [{ id: "a1" }] },
        beta: { baseUrl: "https://beta.invalid/v1", models: [{ id: "b1" }] },
      },
    },
    apiKeyProviders: [
      { id: "anthropic", displayName: "Anthropic", configured: true, source: "stored", modelCount: 1 },
    ],
    enabledProviders: [
      {
        id: "anthropic",
        name: "Anthropic",
        enabledCount: 1,
        models: [{ ref: "anthropic/claude-sonnet-4-5", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", reasoning: true, contextWindow: 200000, enabled: true }],
      },
    ],
  });

  // `alpha` (folded) -> `tmp`, `beta` (open) -> `alpha`, `tmp` -> `beta`.
  // Note: selecting `beta` by clicking its row leaves it open, so `alpha` ends open and `beta` ends folded.
  await panel.typeProviderId("tmp");
  await panel.clickRename();
  await panel.selectSidebarRow("beta");
  await panel.typeProviderId("alpha");
  await panel.clickRename();
  // Select `tmp` without clicking its row? Clicking `tmp`'s row unfolds it in Settings, so fold it back via chevron to keep Settings folded too.
  await panel.selectSidebarRow("tmp");
  await panel.toggleFold("tmp");
  await panel.typeProviderId("beta");
  await panel.clickRename();

  // Also add a context-window override on managed `anthropic`, Save, then clear it and Save again.
  await panel.selectSidebarRow("Anthropic");
  await panel.typeContextOverride("128000");
  await panel.clickSave();

  assert.deepEqual([...loadFoldedProviders("settings")], ["beta"]);
  assert.deepEqual([...loadFoldedProviders("selector")].sort(), ["anthropic", "beta"]);

  await panel.typeContextOverride("");
  await panel.clickSave();
  assert.deepEqual([...loadFoldedProviders("selector")].sort(), ["anthropic", "beta"]);
});
