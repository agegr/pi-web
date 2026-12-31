// The card's words, in the page's language where it is Chinese, else in English.

const en = {
  connecting: "Connecting…",
  starting: "Starting…",
  lost: "Connection lost, trying again…",
  slow: "No picture yet, trying again…",
  locked: "Unlock the computer or dismiss the administrator prompt there to continue.",
  elsewhere: "The screen shows on another page now.",
  showHere: "Show it here",
  stoppedThere: "Someone stopped sharing the screen.",
  again: "Try again",
  noCodecs: "This browser can't show the video: it needs WebCodecs, over https or on 127.0.0.1.",
  noDriver: (file: string) =>
    `A program is missing on the computer: ${file}. Install the extension again: an antivirus may have removed it. In a checkout, run npm run driver.`,
  oldPiWeb: "The remote desktop needs a newer Pi Web. Update it on the computer.",
  permissions: (names: string[], holder: string) =>
    `macOS needs your permission: in System Settings › Privacy & Security on the Mac, allow "${holder}" under ${names.join(" and ")}.`,
  ask: "Open the settings on the Mac",
  failed: (why: string) => `That did not work: ${why}`,
  inUse: "Someone is using this computer right now.",
  tooSlow: "That took too long and was left out. Do it again.",
  tooLong: "That text is too long to type at once.",
  released: "What you held was let go: the connection was away for a moment.",
  noSound: "Audio is unavailable right now.",
  administrator: "Cannot control an app running as administrator.",
  keyboard: "Keyboard",
  hold: "Hold the mouse button",
  fit: "Fill the height",
  display: "Next display",
  soundOn: "Turn the sound on",
  soundOff: "Turn the sound off",
  screen: "Screen",
};

const zh: typeof en = {
  connecting: "正在连接…",
  starting: "正在启动…",
  lost: "连接断开，正在重连…",
  slow: "还没有画面，正在重试…",
  locked: "请在电脑上解锁或关闭管理员确认框后继续。",
  elsewhere: "画面正在另一个页面显示。",
  showHere: "在这里显示",
  stoppedThere: "有人停止了屏幕共享。",
  again: "重试",
  noCodecs: "这个浏览器放不了视频：需要支持 WebCodecs，并通过 https 或 127.0.0.1 打开。",
  noDriver: (file) => `电脑上缺少程序：${file}。它可能被杀毒软件删除了，请重新安装这个扩展。从源码运行时，请执行 npm run driver。`,
  oldPiWeb: "远程桌面需要更新版本的 Pi Web，请在电脑上更新。",
  permissions: (names, holder) =>
    `macOS 需要授权：在 Mac 的“系统设置 › 隐私与安全性”里，打开${names.map((name) => `“${name}”`).join("和")}，${names.length > 1 ? "分别" : ""}允许“${holder}”。`,
  ask: "在 Mac 上打开设置",
  failed: (why) => `没有成功：${why}`,
  inUse: "有人正在使用这台电脑。",
  tooSlow: "等太久了，刚才的操作没有执行，请再试一次。",
  tooLong: "文字太长，不能一次输入。",
  released: "连接中断了一下，按住的键已松开。",
  noSound: "暂时无法播放电脑的声音。",
  administrator: "无法控制以管理员身份运行的程序。",
  keyboard: "键盘",
  hold: "按住鼠标键",
  fit: "填满高度",
  display: "下一个屏幕",
  soundOn: "打开声音",
  soundOff: "关闭声音",
  screen: "屏幕",
};

/** The names System Settings gives the permissions, by the driver's. */
const PERMISSIONS_ZH: Record<string, string> = {
  Accessibility: "辅助功能",
  "Screen & System Audio Recording": "录屏与系统录音",
};

export type Words = typeof en;

export function wordsFor(locale: string): Words {
  return locale.toLowerCase().startsWith("zh") ? zh : en;
}

export function permissionNames(names: readonly string[], locale: string): string[] {
  return names.map((name) => (locale.toLowerCase().startsWith("zh") ? PERMISSIONS_ZH[name] ?? name : name));
}
