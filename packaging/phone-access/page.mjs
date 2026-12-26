// The page that sets a phone up. The phone gets its configuration as text: the
// EasyTier app has no scanner, so any camera app reads the code and the user
// pastes what it says into the EasyTier app.

import qrcode from "qrcode-generator";

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Black on white in any theme: some scanners cannot read an inverted code. */
export function qrSvg(text) {
  const code = qrcode(0, "L");
  code.addData(text, "Byte");
  code.make();
  const count = code.getModuleCount();
  let path = "";
  for (let y = 0; y < count; y++) for (let x = 0; x < count; x++) if (code.isDark(y, x)) path += `M${x + 4} ${y + 4}h1v1h-1z`;
  const size = count + 8;
  return `<svg viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img" aria-label="QR"><path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`;
}

export function contentSecurityPolicy(nonce) {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

export function renderPage({ strings, lang, nonce, port, config, login, nodes, defaultNodes }) {
  const L = (key, ...args) => {
    let next = 0;
    return (strings[key] ?? key).replace(/%@/g, () => args[next++] ?? "");
  };
  const T = (key, ...args) => escape(L(key, ...args));
  const address = `http://127.0.0.1:${port}`;
  const texts = {
    starting: L("phone.status.starting"),
    offline: L("phone.status.offline"),
    waiting: L("phone.status.waiting"),
    connected: L("phone.status.connected"),
    failed: L("phone.status.failed"),
    copied: L("phone.page.copied"),
    badNode: L("phone.page.badNode"),
    saveFailed: L("phone.page.saveFailed"),
    confirmKey: L("phone.page.newKeyConfirm"),
    confirmNode: L("phone.page.nodeConfirm"),
    stopped: L("phone.status.stopped"),
  };
  return `<!DOCTYPE html>
<html lang="${escape(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${T("phone.page.title")} · Pi Web</title>
<style nonce="${nonce}">
:root { color-scheme: light dark; --text: light-dark(#1d1d1f, #ececee); --soft: light-dark(#66666c, #a0a0a8); --line: light-dark(#dcdce0, #3a3a40); --back: light-dark(#fff, #1c1c1f); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--back); color: var(--text); font: 16px/1.6 system-ui, sans-serif; }
main { max-width: 620px; margin: 0 auto; padding: 48px 24px; }
h1 { margin: 0 0 4px; font-size: 26px; }
h2 { margin: 0 0 4px; font-size: 17px; }
p { margin: 0 0 12px; }
ol { margin: 32px 0; padding: 0; list-style: none; counter-reset: step; }
li { position: relative; padding: 0 0 28px 44px; counter-increment: step; }
li::before { content: counter(step); position: absolute; left: 0; top: 0; width: 28px; height: 28px; border: 1px solid var(--line); border-radius: 50%; text-align: center; line-height: 26px; font-size: 14px; }
svg { display: block; width: 300px; max-width: 100%; margin: 12px 0; border: 1px solid var(--line); border-radius: 8px; }
code { font: 14px ui-monospace, Consolas, monospace; }
button, .button { display: inline-block; margin: 0 8px 8px 0; padding: 6px 14px; border: 1px solid var(--line); border-radius: 8px; background: none; color: inherit; font: inherit; font-size: 14px; text-decoration: none; cursor: pointer; }
button:hover, .button:hover { border-color: var(--soft); }
input { width: 100%; margin: 0 0 8px; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px; background: none; color: inherit; font: 14px ui-monospace, Consolas, monospace; }
label, .soft { color: var(--soft); font-size: 14px; }
details { border-top: 1px solid var(--line); padding-top: 20px; }
summary { cursor: pointer; margin-bottom: 12px; }
a { color: inherit; }
</style>
</head>
<body>
<main>
<h1>${T("phone.page.title")}</h1>
<p id="status" class="soft" role="status">${T("phone.status.starting")}</p>
<ol>
<li><h2>${T("phone.page.install")}</h2>
<p><a class="button" href="https://easytier.cn/${lang.startsWith("zh") ? "" : "en/"}guide/download.html" target="_blank" rel="noreferrer">${T("phone.page.download")}</a></p></li>
<li><h2>${T("phone.page.scan")}</h2>
${qrSvg(login + config)}
<p><button id="copy">${T("phone.page.copy")}</button><a class="button" href="pi-web-phone.toml" download>${T("phone.page.file")}</a></p>
<p>${T("phone.page.paste")}</p>
<p class="soft">${T("phone.page.secret")}</p></li>
<li><h2>${T("phone.page.open")}</h2>
<p><code>${escape(address)}</code></p>
<p>${T("phone.page.signIn")}</p></li>
</ol>
<details>
<summary>${T("phone.page.network")}</summary>
<label for="nodes">${T("phone.page.node")}</label>
<input id="nodes" value="${escape(nodes.join(", "))}" placeholder="${escape(defaultNodes.join(", "))}" spellcheck="false" autocomplete="off">
<p id="problem" class="soft" role="alert"></p>
<p><button id="save">${T("phone.page.saveNode")}</button><button id="key">${T("phone.page.newKey")}</button></p>
</details>
</main>
<script nonce="${nonce}">
const texts = ${JSON.stringify(texts).replace(/</g, "\\u003c")};
const login = ${JSON.stringify(login).replace(/</g, "\\u003c")};
const config = ${JSON.stringify(config).replace(/</g, "\\u003c")};
const $ = (id) => document.getElementById(id);
async function poll() {
  try {
    const { state, phones, login: current } = await (await fetch("status")).json();
    // Used or expired: show the next one.
    if (current && !login.includes(current)) location.reload();
    $("status").textContent = texts[state].replace("%@", phones);
  } catch {
    $("status").textContent = texts.stopped;
  }
  setTimeout(poll, 2000);
}
poll();
$("copy").onclick = async (event) => {
  const button = event.target, label = button.textContent;
  await navigator.clipboard.writeText(config);
  button.textContent = texts.copied;
  setTimeout(() => { button.textContent = label; }, 1500);
};
async function change(action, body) {
  const response = await fetch(action, { method: "POST", body: JSON.stringify(body) });
  if (response.ok) location.reload();
  else $("problem").textContent = response.status === 400 ? texts.badNode : texts.saveFailed;
}
$("save").onclick = () => { if (confirm(texts.confirmNode)) change("nodes", { nodes: $("nodes").value.trim() || $("nodes").placeholder }); };
$("key").onclick = () => { if (confirm(texts.confirmKey)) change("key", {}); };
</script>
</body>
</html>
`;
}
