// The card's words, in the page's language where it is Chinese, else in English.

const en = {
  connecting: "Connecting…",
  starting: "Starting…",
  lost: "Connection lost, trying again…",
  slow: "No picture yet, trying again…",
  locked: "The Mac is locked. Unlock it there to go on.",
  elsewhere: "The screen shows on another page now.",
  showHere: "Show it here",
  stoppedThere: "Someone at the Mac stopped the sharing.",
  again: "Try again",
  noCodecs: "This browser can't show the video: it needs WebCodecs, over https or on 127.0.0.1.",
  noDriver: "The driver is not built yet. Run this in the extension's folder on the Mac: npm run driver",
  permission: (name: string, holder: string) =>
    `macOS needs a permission: allow "${holder}" under ${name}, in System Settings › Privacy & Security on the Mac.`,
  ask: "Open that page on the Mac",
  failed: (why: string) => `That did not work: ${why}`,
  inUse: "Someone is using the Mac right now.",
  tooSlow: "That took too long and was left out. Do it again.",
  tooLong: "That text is too long to type at once.",
  released: "What you held was let go: the connection was away for a moment.",
  noSound: "The Mac gives no sound right now.",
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
  locked: "Mac 已锁屏，需要先在电脑上解锁。",
  elsewhere: "画面正在另一个页面显示。",
  showHere: "在这里显示",
  stoppedThere: "有人在 Mac 上停止了共享。",
  again: "重试",
  noCodecs: "这个浏览器放不了视频：需要支持 WebCodecs，并通过 https 或 127.0.0.1 打开。",
  noDriver: "驱动还没有编译。请在 Mac 上的扩展目录里运行：npm run driver",
  permission: (name, holder) => `macOS 需要授权：在 Mac 的“系统设置 › 隐私与安全性 › ${name}”里允许“${holder}”。`,
  ask: "在 Mac 上打开这一页",
  failed: (why) => `没有成功：${why}`,
  inUse: "有人正在使用这台 Mac。",
  tooSlow: "等太久了，刚才的操作没有执行，请再试一次。",
  tooLong: "文字太长，不能一次输入。",
  released: "连接中断了一下，按住的键已松开。",
  noSound: "Mac 那边现在没有声音传来。",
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

export function permissionName(name: string, locale: string): string {
  return locale.toLowerCase().startsWith("zh") ? PERMISSIONS_ZH[name] ?? name : name;
}
