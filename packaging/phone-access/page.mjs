// The page that sets a phone up: a code for the Pi Web app to scan. The
// EasyTier app works too, by hand: it has no scanner, so any camera app reads
// a code of its configuration and the user pastes it. Not on an iPhone, whose camera
// offers to search the web for such a text, the key in it included: there the
// configuration goes over as a file.

import qrcode from "qrcode-generator";

// Its own way keeps one byte of each character.
qrcode.stringToBytes = (text) => [...new TextEncoder().encode(text)];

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

export function renderPage({ strings, lang, nonce, port, code, config, nodes, defaultNodes }) {
  const L = (key, ...args) => {
    let next = 0;
    // What the page's script fills in stays.
    return (strings[key] ?? key).replace(/%@/g, () => args[next++] ?? "%@");
  };
  const T = (key, ...args) => escape(L(key, ...args));
  const address = `http://127.0.0.1:${port}`;
  const texts = {
    starting: L("phone.status.starting"),
    offline: L("phone.status.offline"),
    waiting: L("phone.status.waiting"),
    connected: L("phone.status.connected"),
    phone: L("phone.page.phone"),
    direct: L("phone.page.direct"),
    relayed: L("phone.page.relayed"),
    via: L("phone.page.via"),
    nodeName: L("phone.page.nodeName"),
    apart: L("phone.page.notConnected"),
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
:root { color-scheme: light dark; --bg: light-dark(#fff, #1a1a1a); --panel: light-dark(#f5f5f5, #242424); --hover: light-dark(#eee, #2e2e2e); --border: light-dark(#e0e0e0, #454545); --text: light-dark(#1a1a1a, #e8e8e8); --muted: light-dark(#515c6b, #b7b7b7); --accent: light-dark(#245bce, #a4c2f4); }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 14px/1.6 system-ui, sans-serif; }
main { width: min(100%, 408px); margin: 0 auto; padding: 48px 24px; }
h1 { margin: 0 0 2px; font-size: 22px; line-height: 1.3; }
p { margin: 0; }
#status { color: var(--muted); }
#status::before { content: ""; display: inline-block; width: 7px; height: 7px; margin: 0 8px 1px 0; border-radius: 50%; background: var(--border); }
#status[data-state="connected"]::before { background: #2e9d5b; }
#network { margin: 14px 0 0; padding: 0; border: 1px solid var(--border); border-radius: 12px; list-style: none; }
#network:empty { display: none; }
#network li { display: flex; gap: 12px; justify-content: space-between; padding: 6px 16px; font-size: 13px; }
#network li + li { border-top: 1px solid var(--border); }
#network li :first-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#network li :last-child { flex-shrink: 0; font-variant-numeric: tabular-nums; }
#network .phone :first-child { font-weight: 600; }
#network .node, #network .phone :last-child { color: var(--muted); }
svg { display: block; width: 100%; margin: 12px 0; border: 1px solid var(--border); border-radius: 10px; }
.choose { margin: 24px 0 10px; }
.soft, label { color: var(--muted); }
code { font: 13px ui-monospace, Consolas, monospace; }
a { color: var(--accent); }
button, .button { display: inline-block; margin: 0 8px 0 0; padding: 6px 14px; border: 0; border-radius: 8px; background: var(--panel); color: var(--text); font: inherit; font-size: 13px; font-weight: 600; text-decoration: none; cursor: pointer; }
button:hover, .button:hover { background: var(--hover); }
input { width: 100%; margin: 4px 0 12px; padding: 8px 12px; border: 1px solid var(--border); border-radius: 8px; background: none; color: inherit; font: 13px ui-monospace, Consolas, monospace; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.way { margin-bottom: 10px; padding: 0 16px; border: 1px solid var(--border); border-radius: 12px; }
summary { padding: 12px 0; cursor: pointer; }
.way summary { font-weight: 600; }
.settings { margin-top: 28px; border-top: 1px solid var(--border); }
.settings summary { color: var(--muted); }
details > div { padding-bottom: 16px; }
ol { margin: 0 0 12px; padding-left: 20px; }
li { padding: 0 0 6px 4px; }
.note { margin-bottom: 12px; }
#problem:not(:empty) { margin-top: 8px; }
</style>
</head>
<body>
<main>
<h1>${T("phone.page.title")}</h1>
<p id="status" role="status">${T("phone.status.starting")}</p>
<ul id="network"></ul>
<p class="choose">${T("phone.page.choose")}</p>
<details class="way" name="way" open>
<summary>${T("phone.page.app")}</summary>
<div>
<ol>
<li>${T("phone.page.appInstall", "%@").replace("%@", `<a href="https://github.com/agegr/pi-web-android/releases/latest" target="_blank" rel="noreferrer">Pi Web</a>`)}</li>
<li>${T("phone.page.scan")}</li>
</ol>
${qrSvg(code)}
</div>
</details>
<details class="way" name="way">
<summary>${T("phone.page.easytier")}</summary>
<div>
<ol>
<li>${T("phone.page.install", "%@").replace("%@", `<a href="https://easytier.cn/${lang.startsWith("zh") ? "" : "en/"}guide/download.html" target="_blank" rel="noreferrer">EasyTier</a>`)}</li>
<li>${T("phone.page.paste")}</li>
<li>${T("phone.page.open", "%@").replace("%@", `<code>${escape(address)}</code>`)}</li>
</ol>
${qrSvg(config)}
<button class="copy">${T("phone.page.copy")}</button><a class="button" href="pi-web-phone.toml" download>${T("phone.page.file")}</a>
</div>
</details>
<details class="way" name="way">
<summary>${T("phone.page.iphone")}</summary>
<div>
<ol>
<li>${T("phone.page.iphoneInstall", "%@").replace("%@", `<a href="https://apps.apple.com/app/easytier/id6788989728" target="_blank" rel="noreferrer">EasyTier</a>`)}</li>
<li>${T("phone.page.iphoneImport")}</li>
<li>${T("phone.page.open", "%@").replace("%@", `<code>${escape(address)}</code>`)}</li>
</ol>
<p class="soft note">${T("phone.page.iphoneVpn")}</p>
<button class="copy">${T("phone.page.copy")}</button><a class="button" href="pi-web-phone.toml" download>${T("phone.page.file")}</a>
</div>
</details>
<p class="soft">${T("phone.page.secret")}</p>
<details class="settings">
<summary>${T("phone.page.network")}</summary>
<div>
<label for="nodes">${T("phone.page.node")}</label>
<input id="nodes" value="${escape(nodes.join(", "))}" placeholder="${escape(defaultNodes.join(", "))}" spellcheck="false" autocomplete="off">
<button id="save">${T("phone.page.saveNode")}</button><button id="key">${T("phone.page.newKey")}</button>
<p id="problem" class="soft" role="alert"></p>
</div>
</details>
</main>
<script nonce="${nonce}">
const texts = ${JSON.stringify(texts).replace(/</g, "\\u003c")};
const code = ${JSON.stringify(code).replace(/</g, "\\u003c")};
const config = ${JSON.stringify(config).replace(/</g, "\\u003c")};
const $ = (id) => document.getElementById(id);
let listed = "";
/** Phones, then nodes: a name, and how it is reached. */
function list(phones, nodes) {
  const time = (way, ms) => (ms ? way + " · " + ms + " ms" : way);
  const rows = [
    ...phones.map(({ name, direct, via, ms }) => ["phone", name || texts.phone, direct ? time(texts.direct, ms) : via ? texts.via.replace("%@", () => via) : texts.relayed]),
    ...nodes.map(({ name, connected, ms }) => ["node", name, connected ? time(texts.nodeName, ms) : texts.nodeName + " · " + texts.apart]),
  ];
  if (listed === (listed = JSON.stringify(rows))) return;
  $("network").replaceChildren(...rows.map(([kind, ...cells]) => {
    const row = document.createElement("li");
    row.className = kind;
    row.append(...cells.map((text) => Object.assign(document.createElement("span"), { textContent: text })));
    return row;
  }));
}
async function poll() {
  try {
    const { state, phones, nodes, login: current } = await (await fetch("status")).json();
    // Used or expired: show the next one.
    if (!code.includes(current)) location.reload();
    $("status").textContent = texts[state].replace("%@", phones.length);
    $("status").dataset.state = state;
    list(phones, nodes);
  } catch {
    list([], []);
    $("status").textContent = texts.stopped;
    $("status").dataset.state = "stopped";
  }
  setTimeout(poll, 2000);
}
poll();
// A new code reloads the page: the way being followed stays open.
const ways = [...document.querySelectorAll(".way")];
const open = ways[sessionStorage.getItem("way")];
if (open) open.open = true;
ways.forEach((way, index) => { way.ontoggle = () => { if (way.open) sessionStorage.setItem("way", index); }; });
for (const copy of document.querySelectorAll(".copy")) copy.onclick = async (event) => {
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
