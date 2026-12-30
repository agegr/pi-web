import assert from "node:assert/strict";

// `/e2e-suggest <text>` suggests <text> as the extensions that predict the next message do:
// grey text drawn into pi's own editor while it is empty.
export const suggestionExtensionSource = `import { CustomEditor } from "@earendil-works/pi-coding-agent";

export default function (pi) {
  let suggestion = "";
  let redraw = null;
  const install = (ctx) => ctx.ui.setEditorComponent((tui, theme, keybindings) => {
    const editor = new CustomEditor(tui, theme, keybindings);
    redraw = () => tui.requestRender();
    const render = editor.render.bind(editor);
    editor.render = (width) => {
      const lines = [...render(width)];
      const blank = suggestion ? lines[1].match(/ {3,}$/)?.[0] : undefined;
      if (blank) lines[1] = lines[1].slice(0, -blank.length) + ctx.ui.theme.fg("muted", suggestion) + blank.slice(suggestion.length);
      return lines;
    };
    return editor;
  });
  pi.registerCommand("e2e-suggest", {
    handler: async (text, ctx) => {
      if (!redraw) install(ctx);
      suggestion = text;
      redraw();
    },
  });
}`;

export async function checkEditorSuggestion(page, { base, sessionId }) {
  const phone = page.viewportSize().width <= 640;
  const input = page.locator(".chat-input-textarea");
  const button = page.getByRole("button", { name: "Use suggestion", exact: true });
  const sent = [];
  const onRequest = (request) => {
    if (request.method() !== "POST" || !/\/api\/agent\/[^/]+$/.test(new URL(request.url()).pathname)) return;
    const command = request.postDataJSON();
    if (command?.type === "prompt") sent.push(command.message);
  };
  const placeholder = (text) => page.waitForFunction(
    (expected) => document.querySelector(".chat-input-textarea")?.placeholder === expected, text);
  const value = (text) => page.waitForFunction(
    (expected) => document.querySelector(".chat-input-textarea")?.value === expected, text);
  const suggest = async (text) => {
    await input.fill(`/e2e-suggest ${text}`);
    // Ctrl+Enter submits on phones too, without changing their Enter setting.
    await input.press("Control+Enter");
    await placeholder(text);
  };
  const short = "Fix it, then run the tests";
  const long = "Commit the fix with a title that gives the reason, then run every test again and tell me the result";

  await page.goto(`${base}/?session=${sessionId}`, { waitUntil: "domcontentloaded" });
  await input.waitFor();
  const usual = await input.getAttribute("placeholder");
  page.on("request", onRequest);

  await suggest(short);
  assert.equal(await button.count(), phone ? 1 : 0, "only a phone, without Tab, has the button");
  await input.focus();
  await page.keyboard.type("no");
  await placeholder(usual);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await placeholder(short);

  await page.reload({ waitUntil: "domcontentloaded" });
  await placeholder(short);
  if (phone) await button.click();
  else {
    await input.focus();
    await page.keyboard.press("Tab");
  }
  await value(short);
  assert.equal(await input.evaluate((el) => document.activeElement === el), true, "the caret stays in the composer");
  assert.deepEqual(sent, [`/e2e-suggest ${short}`], "a taken suggestion is not sent");
  page.off("request", onRequest);

  await suggest(long);
  const box = await input.evaluate((el) => ({ shown: el.clientHeight, needed: el.scrollHeight }));
  assert.ok(box.shown >= box.needed, `a wrapped suggestion shows whole: ${JSON.stringify(box)}`);
  await input.focus();
  await page.keyboard.press("Escape");
  await placeholder(usual);
  await page.reload({ waitUntil: "domcontentloaded" });
  await input.waitFor();
  await page.waitForTimeout(500);
  assert.equal(await input.getAttribute("placeholder"), usual, "a dismissed suggestion stays away");
  console.log("PASS: an extension's suggested next message shows, is taken and is dismissed");
}
