import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  getPreferredToolPreset,
  setPreferredToolPreset,
} = await jiti.import("./tool-preset-preference.ts");
const { TOOL_PRESET_VALUES } = await jiti.import("./tool-presets.ts");

function createStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) {
      return values.get(key) ?? null;
    },
    setItem(key, value) {
      values.set(key, value);
    },
  };
}

const KEY = "pi-web:tool-preset-by-project";
const stored = (map) => createStorage({ [KEY]: JSON.stringify(map) });

test("a project with no pick, or an invalid one, starts on the configured preset", () => {
  // Never having picked must not pin pi-web's built-ins over settings.json (#700).
  assert.equal(getPreferredToolPreset("/a", createStorage()), "configured");
  assert.equal(getPreferredToolPreset("/a", stored({ "/a": "legacy-value" })), "configured");
  assert.equal(getPreferredToolPreset("/a", createStorage({ [KEY]: "not json" })), "configured");
  assert.equal(getPreferredToolPreset("constructor", stored({})), "configured", "only the map's own keys");
  assert.equal(getPreferredToolPreset("/a", stored({ "/a": "full" })), "full");
});

test("a pick in one project never reaches another (#2204)", () => {
  const storage = createStorage();
  setPreferredToolPreset("/a", "full", storage);
  assert.equal(getPreferredToolPreset("/b", storage), "configured");
  setPreferredToolPreset("/b", "read-only", storage);
  assert.equal(getPreferredToolPreset("/a", storage), "full");
  assert.equal(getPreferredToolPreset("/b", storage), "read-only");
});

test("the old pick for every project is not read: it hid each project's own defaultTools", () => {
  assert.equal(getPreferredToolPreset("/a", createStorage({ "pi-tool-preset": "full" })), "configured");
});

test("round-trips every supported tool preset", () => {
  const storage = createStorage();
  for (const preset of TOOL_PRESET_VALUES) {
    setPreferredToolPreset("/a", preset, storage);
    assert.equal(getPreferredToolPreset("/a", storage), preset);
  }
});

test("falls back safely when browser storage is unavailable", () => {
  const unavailable = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
  };

  assert.equal(getPreferredToolPreset("/a", unavailable), "configured");
  assert.doesNotThrow(() => setPreferredToolPreset("/a", "full", unavailable));
  assert.equal(getPreferredToolPreset("/a", null), "configured");
  assert.doesNotThrow(() => setPreferredToolPreset("/a", "full", null));
});

test("falls back when accessing window.localStorage throws", () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, "localStorage", {
    get() { throw new DOMException("blocked", "SecurityError"); },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: blockedWindow,
  });

  try {
    assert.equal(getPreferredToolPreset("/a"), "configured");
    assert.doesNotThrow(() => setPreferredToolPreset("/a", "full"));
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
  }
});
