import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { loadFoldedProviders, moveProviderFolds, saveProviderFolded } = await createJiti(import.meta.url).import("./provider-folds.ts");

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

test("nothing is folded without a readable list", () => {
  for (const value of [null, "not json", "{}", "null"]) assert.equal(loadFoldedProviders("selector", storageWith(value)).size, 0);
  assert.equal(loadFoldedProviders("selector", null).size, 0);
  assert.equal(loadFoldedProviders("selector", { getItem() { throw new Error("blocked"); }, setItem() {} }).size, 0);
  assert.doesNotThrow(() => saveProviderFolded("selector", "relay", true, { getItem: () => null, setItem() { throw new Error("full"); } }));
});

test("a saved rename takes the fold to the new id, and the new id starts as the old one was", () => {
  const storage = storageWith();
  for (const id of ["gw", "stale", "other"]) saveProviderFolded("selector", id, true, storage);
  moveProviderFolds("selector", [{ from: "gw", to: "gw-v2" }, { from: "open", to: "stale" }], storage);
  assert.deepEqual([...loadFoldedProviders("selector", storage)].sort(), ["gw-v2", "other"]);
});
