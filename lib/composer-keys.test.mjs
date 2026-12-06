import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() } });
const { composerKeyAction } = await jiti.import("./composer-keys.ts");

// Alt+↑/↓ 的最小 composer 状态：所有菜单关着、不在输入法组合、非移动端。
function state(overrides = {}) {
  return {
    now: 0,
    lastCompositionEndAt: 0,
    isMobile: false,
    enterSendMode: "enter",
    isStreaming: false,
    extensionUiOpen: false,
    extensionUiWaiting: false,
    canSteer: false,
    canFollowUp: false,
    canAbort: false,
    argumentCompletionOwnsEscape: () => false,
    argumentCompletions: { open: true, index: 0, items: [] },
    history: { open: false, index: -1, items: [] },
    slash: { open: false, selected: undefined },
    at: { open: false, index: -1, items: [] },
    hash: { open: false, index: -1, items: [] },
    value: "",
    ...overrides,
  };
}

function key(overrides = {}) {
  return { key: "ArrowDown", shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...overrides };
}

test("Alt+ArrowUp/Down switches sessions when no menu is open", () => {
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowUp" }), state()), { type: "switchSession", direction: "up" });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), state()), { type: "switchSession", direction: "down" });
  // 草稿非空也切（拍板：无条件优先，选文本交给别的键）。
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), state({ value: "draft text" })), { type: "switchSession", direction: "down" });
  // 运行中也切：排队/停止是 Enter 和 Esc 的事，方向键不参与。
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), state({ isStreaming: true, canSteer: true, canAbort: true })), { type: "switchSession", direction: "down" });
});

test("other modifiers on arrows never switch sessions", () => {
  // 只认 Alt：Ctrl/Shift/Meta 的方向键保持原有行为（空草稿无菜单时落回 native）。
  assert.deepEqual(composerKeyAction(key({ ctrlKey: true, key: "ArrowDown" }), state()), { type: "native" });
  assert.deepEqual(composerKeyAction(key({ shiftKey: true, key: "ArrowDown" }), state()), { type: "native" });
  assert.deepEqual(composerKeyAction(key({ metaKey: true, key: "ArrowUp" }), state()), { type: "native" });
  assert.deepEqual(composerKeyAction(key({ altKey: true, ctrlKey: true, key: "ArrowDown" }), state()), { type: "native" });
  assert.deepEqual(composerKeyAction(key({ altKey: true, shiftKey: true, key: "ArrowDown" }), state()), { type: "native" });
  // 无修饰键的方向键不触发切换，原有行为不动（空草稿 ↑ 开历史）。
  assert.deepEqual(composerKeyAction(key({ key: "ArrowUp" }), state({ history: { open: false, index: -1, items: ["h1"] } })), { type: "openHistory" });
  assert.deepEqual(composerKeyAction(key({ key: "ArrowDown" }), state({ value: "draft" })), { type: "native" });
});

test("an open menu keeps the Alt+arrows for itself", () => {
  // 菜单分支不检查修饰键，Alt+方向键也归它们：切换分支必须在菜单全关时才生效。
  const argument = state({ argumentCompletions: { open: true, index: 0, items: [{}, {}] } });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), argument), { type: "selectArgumentCompletion", index: 1 });
  const history = state({ history: { open: true, index: 0, items: ["h1", "h2"] } });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), history), { type: "selectHistory", index: 1 });
  const at = state({ at: { open: true, index: 0, items: [{}, {}] } });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), at), { type: "selectAt", index: 1 });
  const hash = state({ hash: { open: true, index: 0, items: [{}, {}] } });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), hash), { type: "selectHash", index: 1 });
  // 斜杠菜单单独验证：它的分支在切换分支之前单独判断，也要吃掉 Alt+方向键。
  const slash = state({ slash: { open: true, selected: { name: "help" } }, value: "/he" });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), slash), { type: "moveSlash", direction: "down" });
});

test("an IME composition keeps the Alt+arrows for itself", () => {
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown", isComposing: true }), state()), { type: "native" });
});

test("extension UI waiting on the person keeps the Alt+arrows from switching", () => {
  // 等待中的 web 卡片只计入 extensionUiWaiting，不计入 extensionUiOpen：
  // 这里若切走，ChatWindow 重挂载会丢掉等待用户的卡片，且事件被
  // preventDefault 后全局守卫再也拦不住，所以必须在 composer 就让路。
  const waiting = state({ extensionUiWaiting: true, isStreaming: true, canAbort: true });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowDown" }), waiting), { type: "native" });
  assert.deepEqual(composerKeyAction(key({ altKey: true, key: "ArrowUp" }), waiting), { type: "native" });
});
