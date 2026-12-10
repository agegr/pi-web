import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { OAUTH_LOGIN_TEXT, localizeOAuthText } = await jiti.import("./oauth-login-text.ts");
const { interpolateMessage } = await jiti.import("./i18n/format.ts");
const { getLocalePlugin, getSupportedLocales } = await jiti.import("./i18n/registry.ts");

const translator = (locale) => (key, params) => interpolateMessage(getLocalePlugin(locale).messages[key], params);

/** The source of pi's built-in sign-ins, and of the SDK's adapter for extension providers' old callbacks. */
async function piLoginSource() {
  const oauthDir = new URL("../node_modules/@earendil-works/pi-ai/dist/auth/oauth/", import.meta.url);
  const files = (await readdir(oauthDir)).filter((name) => name.endsWith(".js")).map((name) => new URL(name, oauthDir));
  files.push(new URL("../node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js", import.meta.url));
  return (await Promise.all(files.map((file) => readFile(file, "utf8")))).join("\n");
}

test("every line Pi Web translates is still one pi's sign-ins send", async () => {
  const source = await piLoginSource();
  for (const { pi } of OAUTH_LOGIN_TEXT) {
    // A `{name}` part is a template expression in pi's source, or a name written
    // out in each provider's own line ("Select Anthropic login method:").
    const pattern = pi
      .split(/\{\w+\}/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("(?:\\$\\{[^}]+\\}|[A-Z][\\w ]*?)");
    assert.match(source, new RegExp(pattern), `pi no longer sends: ${pi}`);
  }
});

test("a known line reads in the user's locale, with the parts pi filled in", () => {
  const zh = translator("zh-CN");
  assert.equal(localizeOAuthText("Finishing sign-in...", zh), "正在完成登录…");
  assert.equal(localizeOAuthText("Unpaid Services terms", zh), "查看条款");
  assert.equal(localizeOAuthText("Select OpenAI Codex login method:", zh), "选择 OpenAI Codex 的登录方式：");
  assert.equal(
    localizeOAuthText("Listening for OpenRouter OAuth callback on http://localhost:3000/callback", zh),
    "正在 http://localhost:3000/callback 等待 OAuth 回调",
  );
  assert.equal(localizeOAuthText("Listening for OAuth callback on http://127.0.0.1:1455/cb", zh), "正在 http://127.0.0.1:1455/cb 等待 OAuth 回调");
});

test("text Pi Web does not know is shown as pi sent it", () => {
  const zh = translator("zh-CN");
  for (const text of ["Log in to Acme with your badge", "Finishing sign-in", "Finishing sign-in... now", ""]) {
    assert.equal(localizeOAuthText(text, zh), text);
  }
});

test("every locale translates every line, keeping its parts", () => {
  for (const locale of getSupportedLocales()) {
    const { messages } = getLocalePlugin(locale);
    for (const { pi, key } of OAUTH_LOGIN_TEXT) {
      assert.ok(messages[key], `${locale}: ${key}`);
      for (const [, name] of messages[key].matchAll(/\{(\w+)\}/g)) {
        assert.ok(pi.includes(`{${name}}`), `${locale}: ${key} uses {${name}}, which "${pi}" does not fill`);
      }
    }
  }
});
