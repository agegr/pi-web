// The page is static English; this script picks the language, points the main
// button at the zip for this computer, and shows the latest release's version.

const REPO = "agegr/pi-web";
const ZIP_URL = (zip) => `https://github.com/${REPO}/releases/latest/download/Pi-Web-${zip}.zip`;
const LANG_KEY = "pi-web-site-lang";

const STRINGS = {
  en: {
    "download.macos": "Download for Mac",
    "download.windows": "Download for Windows",
    "mac.arm": "Apple silicon",
    "release.new": "What's new in {tag}",
    "lang.other": "中文",
    copied: "Copied",
  },
  zh: {
    "meta.title": "Pi Web：pi 编程智能体的浏览器界面",
    "meta.desc": "Pi Web 是 pi 编程智能体的本地浏览器界面。下载 Mac 或 Windows 版，或通过 npm 运行。",
    "shot.alt": "Pi Web 展示一个 pi 会话，包含工具调用、会话列表和项目文件",
    "shot.label": "在线试用",
    "shot.try": "在这里试用",
    "shot.full": "在新标签页打开",
    "lang.other": "English",
    "nav.demo": "演示",
    "nav.install": "安装",
    "release.new": "{tag} 更新内容",
    "hero.title": "pi 编程智能体的浏览器界面",
    "hero.lede": "在浏览器里查找和继续 pi 会话、运行智能体、管理模型和项目文件。Pi Web 与 pi 共用同一套配置和会话。",
    "hero.get": "获取 Pi Web",
    "hero.demo": "在线试用",
    "hero.firstLaunch": "第一次打开时：",
    "download.macos": "下载 Mac 版",
    "download.windows": "下载 Windows 版",
    "f.sessions.t": "按项目整理的会话",
    "f.sessions.d": "查找、继续、分支和导出对话，并查看运行状态、上下文占用和花费。",
    "f.files.t": "文件与 Diff",
    "f.files.d": "浏览项目文件、查看 Git Diff，预览 Markdown、图片、PDF 等。",
    "f.worktrees.t": "Git worktree",
    "f.worktrees.d": "在侧边栏切换 checkout，同一仓库的会话归在一起。",
    "f.settings.t": "模型与插件",
    "f.settings.d": "登录 Provider、选择模型、安装插件和技能，都在浏览器里完成。",
    "f.extensions.t": "沿用你的 pi 扩展",
    "f.extensions.d": "为 pi CLI 写的扩展，在这里同样可用。",
    "f.devices.t": "手机上也能用",
    "f.devices.d": "设置密码后，就能在同一网络的手机或平板上打开 Pi Web。",
    "install.title": "安装",
    "mac.req": "macOS 13.5 或更高",
    "mac.arm": "Apple 芯片",
    "mac.which": "不确定是哪种？苹果菜单 → 关于本机：显示<b>芯片</b>的是 Apple 芯片，显示<b>处理器</b>的是 Intel。",
    "mac.s1": "打开 zip，把 <b>Pi Web</b> 拖进“应用程序”，然后打开它。",
    "mac.s2": "macOS 提示无法验证 Pi Web：点<b>完成</b>。",
    "mac.s3": "在 系统设置 → 隐私与安全性 中点<b>仍要打开</b>，再点一次<b>仍要打开</b>。",
    "mac.once": "只有第一次需要。之后 Pi Web 会自己更新。",
    "guide.mac": "Mac 版说明",
    "win.req": "Windows 10 或 11",
    "win.which": "不确定是哪种？设置 → 系统 → 系统信息：<b>系统类型</b>会写明 x64 或 ARM。",
    "win.s1": "把 zip 解压到一个长期保留的文件夹，不要放在 Program Files 下。",
    "win.s2": "打开文件夹，运行 <b>Pi Web.exe</b>。",
    "win.s3": "如果 SmartScreen 提示“Windows 已保护你的电脑”，点<b>更多信息</b>，再点<b>仍要运行</b>。",
    "win.bash": "pi 通过 Bash 执行命令：安装 <a href=\"https://git-scm.com/download/win\">Git for Windows</a>，或在 设置 → 常规 中改用 PowerShell。",
    "guide.win": "Windows 版说明",
    "npm.title": "Linux 和服务器",
    "npm.req": "Node.js 22.19 或更高",
    "npm.global": "或安装 <code>pi-web</code> 命令：<code>npm install -g @agegr/pi-web@latest</code>",
    "npm.docker": "Docker：<code>ghcr.io/agegr/pi-web</code>",
    "guide.readme": "中文 README",
    copy: "复制",
    copied: "已复制",
    "footer.pi": "基于 <a href=\"https://github.com/earendil-works/pi\">pi</a> 构建。",
    "footer.releases": "版本发布",
    "footer.license": "MIT 许可证",
  },
};

const $ = (selector) => document.querySelector(selector);
const textNodes = [...document.querySelectorAll("[data-i18n], [data-i18n-html]")];
const shotImage = $(".shot img");
const shotLink = $(".shot-link");
const descriptionMeta = $('meta[name="description"]');
const guideLinks = [...document.querySelectorAll("[data-href-zh]")];

// The English text is what the page was written with.
for (const node of textNodes) {
  node.dataset.en = node.hasAttribute("data-i18n-html") ? node.innerHTML : node.textContent;
}
for (const link of guideLinks) link.dataset.hrefEn = link.getAttribute("href");
const english = {
  "meta.title": document.title,
  "meta.desc": descriptionMeta.content,
  "shot.alt": shotImage.alt,
  "shot.label": shotLink.getAttribute("aria-label"),
};

let lang = "en";
let platform = null; // { os: "macos" | "windows", arch: "arm64" | "x64" }
let release = null; // { tag, url } of the latest published release

function t(key) {
  return STRINGS[lang][key] ?? STRINGS.en[key] ?? english[key] ?? key;
}

function preferredLanguage() {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === "en" || stored === "zh") return stored;
  } catch {
    // Storage can be unavailable (private windows, blocked cookies).
  }
  return (navigator.languages || [navigator.language]).some((tag) => /^zh\b/i.test(tag || "")) ? "zh" : "en";
}

function applyLanguage(next) {
  lang = next;
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  for (const node of textNodes) {
    const key = node.dataset.i18n ?? node.dataset.i18nHtml;
    const value = lang === "en" ? node.dataset.en : STRINGS.zh[key] ?? node.dataset.en;
    if (node.hasAttribute("data-i18n-html")) node.innerHTML = value;
    else node.textContent = value;
  }
  for (const link of guideLinks) link.href = lang === "zh" ? link.dataset.hrefZh : link.dataset.hrefEn;
  document.title = t("meta.title");
  descriptionMeta.content = t("meta.desc");
  shotImage.alt = t("shot.alt");
  if (shotLink.hasAttribute("href")) shotLink.setAttribute("aria-label", t("shot.label"));
  const frame = document.querySelector(".shot iframe");
  if (frame) frame.title = t("shot.label");
  const toggle = $("#lang-toggle");
  toggle.textContent = t("lang.other");
  toggle.hidden = false;
  renderDownload();
  renderRelease();
}

async function detectPlatform() {
  const ua = navigator.userAgent;
  const uaData = navigator.userAgentData;
  // Phones and tablets get the install list. iPadOS reports itself as a Mac.
  if (uaData?.mobile || /iPhone|iPad|iPod|Android/i.test(ua)) return null;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return null;
  const os = /Mac/.test(ua) ? "macos" : /Windows/.test(ua) ? "windows" : null;
  if (!os) return null;
  let arch = null;
  try {
    // Chromium browsers say whether the CPU is Arm. Safari and Firefox do not,
    // so a Mac gets Apple silicon, which every Mac since 2020 has.
    const { architecture } = await uaData.getHighEntropyValues(["architecture"]);
    if (architecture === "arm") arch = "arm64";
    if (architecture === "x86") arch = "x64";
  } catch {
    // No userAgentData: fall back below.
  }
  arch ??= os === "macos" || /ARM64|aarch64/i.test(ua) ? "arm64" : "x64";
  return { os, arch };
}

function archLabel(os, arch) {
  if (os === "macos") return arch === "arm64" ? t("mac.arm") : "Intel";
  return arch === "arm64" ? "Arm64" : "x64";
}

function renderDownload() {
  const button = $("#primary-download");
  const firstLaunch = $("#first-launch");
  if (!platform) return;
  const { os, arch } = platform;
  const other = arch === "arm64" ? "x64" : "arm64";
  button.textContent = t(`download.${os}`);
  button.href = ZIP_URL(`${os}-${arch}`);
  const archSlot = $("#download-arch");
  archSlot.textContent = archLabel(os, arch);
  archSlot.hidden = false;
  const otherLink = document.createElement("a");
  otherLink.href = ZIP_URL(`${os}-${other}`);
  otherLink.textContent = archLabel(os, other);
  const otherSlot = $("#download-other");
  otherSlot.replaceChildren(otherLink);
  otherSlot.hidden = false;
  $("#download-meta").hidden = false;
  // Point out this computer's card and zip in the install section too.
  platformCard().classList.add("current");
  document.querySelector(`[data-zip="${os}-${arch}"]`).classList.add("match");
  if (!firstLaunch.hidden) showFirstLaunch();
}

function platformCard() {
  return platform.os === "macos" ? $("#install-mac") : $("#install-windows");
}

function showFirstLaunch() {
  $("#first-launch-steps").innerHTML = platformCard().querySelector(".steps").innerHTML;
  $("#first-launch").hidden = false;
}

function renderRelease() {
  if (!release) return;
  const pill = $("#release-pill");
  pill.href = release.url;
  $("#release-text").textContent = t("release.new").replace("{tag}", release.tag);
  pill.hidden = false;
}

async function showLatestVersion() {
  try {
    const response = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!response.ok) return;
    const latest = await response.json();
    if (typeof latest.tag_name !== "string" || typeof latest.html_url !== "string") return;
    release = { tag: latest.tag_name, url: latest.html_url };
    renderRelease();
  } catch {
    // Offline or rate-limited: the page works without the version.
  }
}

$("#lang-toggle").addEventListener("click", () => {
  const next = lang === "en" ? "zh" : "en";
  try {
    localStorage.setItem(LANG_KEY, next);
  } catch {
    // Not remembered; the switch still applies to this visit.
  }
  applyLanguage(next);
});

$("#primary-download").addEventListener("click", () => {
  if (platform) showFirstLaunch();
});

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
    } catch {
      return;
    }
    button.textContent = t("copied");
    setTimeout(() => {
      button.textContent = lang === "en" ? button.dataset.en : t("copy");
    }, 1500);
  });
}

// The demo is a whole app, several megabytes of script, and it takes the
// mouse wheel while the pointer is over it. So the page shows a screenshot and
// loads the demo in its place only when someone clicks it on a desktop; on a
// phone or in a narrow window the link opens the demo on its own page.
const embedDemo = matchMedia("(min-width: 900px) and (pointer: fine)");
const shot = $("#shot");

function syncShot() {
  shot.classList.toggle("playable", embedDemo.matches && !shot.querySelector("iframe"));
}

function startDemo() {
  if (shot.querySelector("iframe")) return;
  const frame = document.createElement("iframe");
  // The page is light, so the demo inside it is too, whatever the system theme.
  frame.src = `${shotLink.getAttribute("href")}&theme=light`;
  frame.title = t("shot.label");
  // The demo draws itself with script after the frame loads: keep the
  // screenshot on top until the app is on screen, or for a few seconds at most.
  frame.addEventListener("load", () => {
    const shown = Date.now();
    const check = () => {
      const app = frame.contentDocument?.querySelector("textarea");
      if (app || Date.now() - shown > 6000) frame.classList.add("ready");
      else requestAnimationFrame(check);
    };
    check();
  }, { once: true });
  // The screenshot stays underneath until the demo has loaded.
  shotLink.querySelector(".shot-try").remove();
  shotLink.removeAttribute("href");
  shotLink.removeAttribute("aria-label");
  shot.append(frame);
  $("#shot-full").hidden = false;
  syncShot();
}

shotLink.addEventListener("click", (event) => {
  if (!embedDemo.matches || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  startDemo();
});
// The demo lays itself out at the screenshot's 1440 × 900 and is scaled down
// to the box. In a smaller box it stops shrinking at 0.72, so its text stays
// readable, and lays itself out narrower instead.
new ResizeObserver(() => {
  const scale = Math.max(shot.clientWidth / 1440, 0.72);
  shot.style.setProperty("--shot-scale", String(scale));
  shot.style.setProperty("--shot-w", `${shot.clientWidth / scale}px`);
  shot.style.setProperty("--shot-h", `${shot.clientHeight / scale}px`);
}).observe(shot);
embedDemo.addEventListener("change", syncShot);
syncShot();

// The header gets a line under it once the page scrolls.
const header = $(".top");
const syncHeader = () => header.classList.toggle("scrolled", scrollY > 8);
addEventListener("scroll", syncHeader, { passive: true });
syncHeader();

// The pixel scene at the top (site/scene/, built to scene.mjs): the Pi Web
// icon, which turns toward the pointer. It draws over its still; reduced
// motion, Save-Data and browsers without WebGL 2 keep the still.
async function mountScene() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || navigator.connection?.saveData) return;
  if (!document.createElement("canvas").getContext("webgl2")) return;
  const box = $("#scene");
  try {
    const { mount } = await import("./scene.mjs");
    mount(box);
    // Show it once it has drawn its first frames.
    setTimeout(() => box.querySelector("canvas")?.classList.add("ready"), 300);
  } catch {
    // The still stays.
  }
}

if (document.readyState === "complete") mountScene();
else addEventListener("load", mountScene, { once: true });

applyLanguage(preferredLanguage());
detectPlatform().then((found) => {
  platform = found;
  renderDownload();
});
showLatestVersion();
