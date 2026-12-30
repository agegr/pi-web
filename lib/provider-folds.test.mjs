import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  loadFoldedProviders,
  saveFoldedProviders,
  saveProviderFolded,
  syncProviderFolds,
  updateFoldedProviders,
} = await createJiti(import.meta.url).import("./provider-folds.ts");

function storageWith(value = null) {
  const values = new Map();
  return { getItem: (key) => values.has(key) ? values.get(key) : value, setItem: (key, next) => values.set(key, next) };
}

test("a folded provider is kept, and changing one leaves the others", () => {
  const storage = storageWith();
  saveProviderFolded("selector", "relay", true, storage);
  saveProviderFolded("selector", "other", true, storage);
  saveProviderFolded("selector", "relay", false, storage);
  assert.deepEqual([...loadFoldedProviders("selector", storage)], ["other"]);
  assert.equal(loadFoldedProviders("settings", storage).size, 0, "Settings keeps its own list");
});

test("renames move folds across swaps without leaking old ids, and cleared ids start open", () => {
  const storage = storageWith();
  saveFoldedProviders("selector", ["anthropic", "alpha", "deleted", "reused"], storage);
  syncProviderFolds("selector", {
    renames: [{ from: "alpha", to: "beta" }, { from: "beta", to: "alpha" }],
    cleared: ["deleted", "reused"],
  }, storage);
  assert.deepEqual([...loadFoldedProviders("selector", storage)].sort(), ["anthropic", "beta"]);

  // Renaming an unfolded provider onto a deleted folded provider's id leaves the destination open.
  assert.deepEqual(
    [...updateFoldedProviders(new Set(["beta"]), { renames: [{ from: "alpha", to: "beta" }], cleared: ["beta"] })],
    [],
  );
  // Renaming a folded provider onto a deleted provider's id carries the fold over.
  assert.deepEqual(
    [...updateFoldedProviders(new Set(["alpha", "beta"]), { renames: [{ from: "alpha", to: "beta" }], cleared: ["beta"] })],
    ["beta"],
  );
});

test("nothing is folded without a readable list", () => {
  for (const value of [null, "not json", "{}", "null"]) assert.equal(loadFoldedProviders("selector", storageWith(value)).size, 0);
  assert.equal(loadFoldedProviders("selector", null).size, 0);
  assert.equal(loadFoldedProviders("selector", { getItem() { throw new Error("blocked"); }, setItem() {} }).size, 0);
  assert.doesNotThrow(() => saveProviderFolded("selector", "relay", true, { getItem: () => null, setItem() { throw new Error("full"); } }));
});
