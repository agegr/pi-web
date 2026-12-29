import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { loadFoldedProviders, saveProviderFolded } = await createJiti(import.meta.url).import("./model-selector-folds.ts");

function storageWith(value = null) {
  return { value, getItem() { return this.value; }, setItem(_key, next) { this.value = next; } };
}

test("a folded provider is kept, and changing one leaves the others", () => {
  const storage = storageWith();
  saveProviderFolded("relay", true, storage);
  saveProviderFolded("other", true, storage);
  saveProviderFolded("relay", false, storage);
  assert.deepEqual([...loadFoldedProviders(storage)], ["other"]);
});

test("nothing is folded without a readable list", () => {
  for (const value of [null, "not json", "{}", "null"]) assert.equal(loadFoldedProviders(storageWith(value)).size, 0);
  assert.equal(loadFoldedProviders(null).size, 0);
  assert.equal(loadFoldedProviders({ getItem() { throw new Error("blocked"); }, setItem() {} }).size, 0);
  assert.doesNotThrow(() => saveProviderFolded("relay", true, { getItem: () => null, setItem() { throw new Error("full"); } }));
});
