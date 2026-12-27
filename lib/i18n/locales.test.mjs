import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": root }, jsx: { runtime: "automatic" } });
const { isLocale, loadLocale, localeOptions } = await jiti.import("./locales.ts");
const { getLocalePlugin, getSupportedLocales } = await jiti.import("./registry.ts");
const { I18nProvider, useI18n } = await jiti.import("@/hooks/useI18n");

test("the menu lists every registered language with its pack's own name", () => {
  assert.deepEqual(localeOptions.map(({ id }) => id), getSupportedLocales());
  for (const { id, label } of localeOptions) assert.equal(label, getLocalePlugin(id).label, id);
});

test("loads the pack of each language", async () => {
  for (const { id } of localeOptions) {
    const pack = await loadLocale(id);
    assert.equal(pack.id, id);
    assert.deepEqual(pack.messages, getLocalePlugin(id).messages, id);
  }
});

test("only a language Pi Web has counts as a saved choice", () => {
  assert.equal(isLocale("zh-TW"), true);
  assert.equal(isLocale("fr"), true);
  for (const value of ["de", "", "constructor", "toString", null, undefined, 1]) assert.equal(isLocale(value), false);
});

// Six packs in the first load were a quarter of its JavaScript. One static import brings them back.
test("the page's own modules import no pack but English", () => {
  const packs = (path) => [...readFileSync(`${root}${path}`, "utf8")
    .matchAll(/^(?:import|export)(?! type)[^;]*? from "[^"]*?(i18n\/registry|messages\/[\w-]+)";/gm)].map((match) => match[1]);
  assert.deepEqual(packs("lib/i18n/locales.ts"), ["messages/en"]);
  assert.deepEqual(packs("hooks/useI18n.tsx"), ["messages/en"]);
  assert.deepEqual(packs("lib/i18n/format.ts"), []);
});

test("a page that waits for its language sends nothing first; any other starts in English", () => {
  const Label = () => useI18n().t("common.language");
  const render = (props) => renderToStaticMarkup(React.createElement(I18nProvider, props, React.createElement(Label)));
  assert.equal(render({}), "Language");
  assert.equal(render({ waitForLocale: true }), "");
});
