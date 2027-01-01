import assert from "node:assert/strict";
import { join } from "node:path";

export const extensionSource = `export default function (pi) {
  pi.registerCommand("e2e-dialog", {
    handler: async (mode, ctx) => {
      let result;
      if (mode === "timeout") {
        await ctx.ui.select("E2E timeout", ["Wait"], { timeout: 4000 });
        result = await ctx.ui.input("E2E after timeout");
      } else if (mode === "select") {
        result = await ctx.ui.select("E2E select", Array.from({ length: 30 }, (_, i) => "Option " + (i + 1)));
      } else if (mode === "delayed-select") {
        // Opens while the person is already typing their next message.
        await new Promise((resolve) => setTimeout(resolve, 1500));
        result = await ctx.ui.select("E2E delayed-select", ["Yes", "No"]);
      } else if (mode === "delayed-panel") {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        result = await ctx.ui.custom((tui, theme, keybindings, done) => ({
          render: () => ["E2E delayed-panel"],
          handleInput: (data) => done(data === "\\x1b" ? "closed" : "key " + JSON.stringify(data)),
          invalidate() {},
        }), { overlay: true });
      } else if (mode === "prose" || mode === "prose-again") {
        result = await ctx.ui.confirm("E2E prose", "A long sentence that wraps. ".repeat(60));
      } else if (mode === "code") {
        result = await ctx.ui.confirm("E2E code", "Run this?\\n\\n\`\`\`sql\\n" + "CREATE TABLE t (" + Array.from({ length: 2 }, (_, i) => "column_" + i + " VARCHAR(255) NOT NULL").join(", ") + ");\\n\`\`\`");
      } else if (mode === "huge") {
        result = await ctx.ui.confirm("E2E huge", "\`\`\`sql\\n" + "SELECT " + "column_name, ".repeat(80) + "1;\\n\`\`\`");
      } else if (mode === "editor-text") {
        ctx.ui.setEditorText("E2E stale");
        ctx.ui.setEditorText("E2E replaced");
        await ctx.ui.confirm("E2E editor-text", "Replaced");
        ctx.ui.setEditorText("");
        await ctx.ui.confirm("E2E editor-text cleared", "Cleared");
        ctx.ui.pasteToEditor("E2E one");
        ctx.ui.pasteToEditor(" two");
        result = await ctx.ui.confirm("E2E editor-text pasted", "Pasted");
        ctx.ui.pasteToEditor("");
      } else if (mode === "panel") {
        result = await ctx.ui.custom((tui, theme, keybindings, done) => ({
          render: (width) => ["E2E panel", "x".repeat(width)],
          // As pi-system-prompt: Esc closes it, Ctrl+C does nothing (#1974).
          handleInput: (data) => { if (data === "\\x1b") done("closed"); },
          invalidate() {},
        }), { overlay: true, overlayOptions: { width: 140 } });
      } else if (mode === "panel-wrap") {
        // Word-wrapped to the width it is given, so most lines end short of it.
        const words = "Wrap these words to the width the panel gives, as a question with its answers would. ".repeat(12).trim().split(" ");
        result = await ctx.ui.custom((tui, theme, keybindings, done) => ({
          render: (width) => {
            const lines = ["E2E panel-wrap " + width];
            for (const word of words) {
              const last = lines.length > 1 ? lines[lines.length - 1] : null;
              if (last !== null && last.length + 1 + word.length <= width) lines[lines.length - 1] = last + " " + word;
              else lines.push(word);
            }
            return lines;
          },
          handleInput: (data) => { if (data === "\\x1b") done("closed"); },
          invalidate() {},
        }), { overlay: true, overlayOptions: { width: 118 } });
      } else if (mode === "card") {
        // A command's web card placed in the panel (ADR 0008), as pi-tic-tac-toe opens its board.
        let count = 0;
        result = await ctx.ui.custom((tui, theme, keybindings, done) => {
          pi.events.emit("pi-web/v1/claim-ui", {
            entry: "./e2e-web/card.js",
            placement: "panel",
            props: () => ({ count }),
            onMessage: () => { count += 1; tui.requestRender(); },
          });
          return { render: () => ["E2E card " + count], invalidate() {} };
        });
      } else {
        result = await ctx.ui[mode]("E2E " + mode, "Details");
      }
      ctx.ui.notify("E2E " + mode + " result: " + String(result));
    },
  });
}`;

/** The e2e card's module, beside the extension in a folder pi does not load as one. */
export const cardModuleSource = `export default function (card) {
  const button = document.createElement("button");
  const draw = (props) => { button.textContent = "Count " + (props ? props.count : "?"); };
  button.addEventListener("click", () => card.send({ type: "add" }));
  card.el.appendChild(button);
  draw(card.props);
  return { update(next) { draw(next.props); } };
}`;

/** Resolves once the element has kept the same box for two reads in a row; throws after timeout ms. */
async function waitUntilSteady(locator, timeout = 5000) {
  const deadline = Date.now() + timeout;
  let previous = null;
  while (Date.now() < deadline) {
    const box = await locator.boundingBox();
    if (box && previous && ["x", "y", "width", "height"].every((key) => box[key] === previous[key])) return;
    previous = box;
    await locator.page().waitForTimeout(100);
  }
  throw new Error("The element kept moving");
}

export async function checkExtensionDialogs(page, artifacts, width) {
  const commands = [];
  const onRequest = (request) => {
    if (request.method() === "POST" && /\/api\/agent\/[^/]+$/.test(new URL(request.url()).pathname)) {
      commands.push(request.postDataJSON());
    }
  };
  page.on("request", onRequest);
  const start = async (mode) => {
    await page.mouse.move(0, 0);
    await page.locator("[data-minimap-preview-box]").waitFor({ state: "hidden" });
    const input = page.locator("textarea").last();
    await input.fill(`/e2e-dialog ${mode}`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `E2E ${mode}`, exact: true });
    await dialog.waitFor();
    return dialog;
  };
  const finish = async (mode, result) => {
    await page.getByText(`E2E ${mode} result: ${result}`, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "hidden" });
  };

  try {
    const select = await start("select");
    await page.waitForFunction(() => document.activeElement?.textContent === "Option 1");
    for (const [key, expected] of [["ArrowUp", "Option 30"], ["ArrowDown", "Option 1"], ["ArrowRight", "Option 2"], ["ArrowLeft", "Option 1"], ["End", "Option 30"], ["Home", "Option 1"], ["End", "Option 30"]]) {
      await page.keyboard.press(key);
      assert.equal(await page.locator(":focus").textContent(), expected);
    }
    assert.ok(await page.locator(":focus").evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const container = element.parentElement.parentElement.getBoundingClientRect();
      return bounds.top >= container.top && bounds.bottom <= container.bottom;
    }), "Keyboard selection must scroll into view");
    await page.screenshot({ path: join(artifacts, `extension-select-${width}.png`) });
    await page.keyboard.press("Enter");
    await select.waitFor({ state: "hidden" });
    await finish("select", "Option 30");

    // A question that opens while the person writes leaves the focus in the draft, where the
    // next Space would otherwise answer its first option; Shift+Tab from the composer reaches it.
    // Over an empty composer, as right after sending, it takes the focus.
    for (const mode of ["delayed-select", "delayed-panel"]) {
      await page.mouse.move(0, 0);
      await page.locator("[data-minimap-preview-box]").waitFor({ state: "hidden" });
      const composer = page.locator("textarea").last();
      await composer.fill(`/e2e-dialog ${mode}`);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await composer.focus();
      await page.keyboard.type("Next message");
      const dialog = mode === "delayed-select"
        ? page.getByRole("dialog", { name: "E2E delayed-select", exact: true })
        : page.getByRole("dialog").filter({ hasText: "E2E delayed-panel" });
      await dialog.waitFor();
      const before = commands.length;
      await page.keyboard.type(" too");
      assert.equal(await composer.inputValue(), "Next message too", "Keys typed after the question opens stay in the draft");
      await page.waitForTimeout(300);
      assert.equal(commands.slice(before).some(command => command.type === "extension_ui_response" || command.type === "extension_ui_input"), false, "The draft's keys must not answer the question");
      await page.keyboard.press("Shift+Tab");
      assert.ok(await page.locator(":focus").evaluate(element => !!element.closest('[role="dialog"]')), "Shift+Tab from the composer reaches the question");
      if (mode === "delayed-select") {
        // Past Cancel, the last option; Enter on it answers as before.
        await page.keyboard.press("Shift+Tab");
        assert.equal(await page.locator(":focus").textContent(), "No");
        await page.keyboard.press("Enter");
      } else {
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
      }
      await dialog.waitFor({ state: "hidden" });
      await finish(mode, mode === "delayed-select" ? "No" : "closed");
      await page.waitForFunction((element) => document.activeElement === element, await composer.elementHandle());
      await composer.fill("");
    }
    {
      const composer = page.locator("textarea").last();
      await composer.fill("/e2e-dialog delayed-select");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await composer.focus();
      const dialog = page.getByRole("dialog", { name: "E2E delayed-select", exact: true });
      await dialog.waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent === "Yes");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await finish("delayed-select", "undefined");
    }

    for (const mode of ["select", "confirm", "input", "editor"]) {
      const dialog = await start(mode);
      assert.ok(await page.locator(":focus").evaluate(element => element.closest('[role="dialog"]')));
      if (mode === "input" || mode === "editor") {
        await dialog.getByRole("textbox").fill("Preserved draft");
        await dialog.getByRole("button", { name: "Collapse", exact: true }).click();
        await page.getByRole("button", { name: new RegExp(`Awaiting response.*E2E ${mode}`) }).click();
        assert.equal(await dialog.getByRole("textbox").inputValue(), "Preserved draft");
      }
      if (mode === "input" || mode === "editor") await dialog.getByRole("button", { name: "Cancel", exact: true }).focus();
      const before = commands.length;
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await finish(mode, mode === "confirm" ? "false" : "undefined");
      assert.equal(commands.slice(before).filter(command => command.type === "extension_ui_response").length, 1);
      assert.equal(commands.slice(before).some(command => command.type === "abort"), false, "Dialog Esc must not abort the agent");
    }

    // Esc outside an open extension UI stops nothing: in pi's TUI the UI holds the keys, so
    // Esc never reaches the editor's interrupt. A long-lived panel (a game a command keeps
    // open while the agent plays) must survive an Esc meant for something else.
    {
      const composer = await page.locator("textarea").last().elementHandle();
      await page.mouse.move(0, 0);
      await page.locator("[data-minimap-preview-box]").waitFor({ state: "hidden" });
      await composer.fill("/e2e-dialog panel");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const panel = page.getByRole("dialog").filter({ hasText: "E2E panel" });
      await panel.waitFor();
      const before = commands.length;
      await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur());
      await page.keyboard.press("Escape");
      await composer.focus();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
      assert.equal(commands.slice(before).some(command => command.type === "abort"), false, "Esc outside an extension UI must not stop the run");
      assert.ok(await panel.isVisible(), "The panel stays open");
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      await panel.waitFor({ state: "hidden" });
      await finish("panel", "closed");
    }

    // A command's card placed in the panel opens in a right-panel tab beside an idle session:
    // its props draw it, its messages reach the extension, and the tab's close cancels it.
    {
      const panelToggle = page.getByRole("button", { name: /^(Show|Hide) file panel$/ }).first();
      const panelWasOpen = (await panelToggle.getAttribute("aria-label")) === "Hide file panel";
      await page.mouse.move(0, 0);
      await page.locator("[data-minimap-preview-box]").waitFor({ state: "hidden" });
      await page.locator("textarea").last().fill("/e2e-dialog card");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const tab = page.getByRole("tab", { name: "E2E card 0", exact: true });
      await tab.waitFor();
      assert.equal(await tab.getAttribute("aria-selected"), "true", "The card's tab opens selected");
      await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "hidden" });
      // The panel opens with motion: click once the card stops moving, not where the button was mid-way.
      await waitUntilSteady(page.locator("[data-long-lived-ui] iframe"));
      const frame = page.frameLocator("[data-long-lived-ui] iframe");
      await frame.getByRole("button", { name: "Count 0", exact: true }).click();
      await frame.getByRole("button", { name: "Count 1", exact: true }).waitFor();
      await page.getByRole("button", { name: /^Close E2E card / }).click();
      await page.locator("[data-long-lived-ui]").waitFor({ state: "detached" });
      await page.getByText("E2E card result: undefined", { exact: true }).waitFor({ state: "attached" });
      // A phone's panel covers the toolbar's toggle, so hide it with the panel's own button.
      if (!panelWasOpen && (await panelToggle.getAttribute("aria-label")) === "Hide file panel") {
        await page.locator("#file-panel").getByRole("button", { name: "Hide file panel", exact: true }).click();
      }
    }

    const timed = await start("timeout");
    const countdown = timed.getByText(/expires in \ds/);
    await countdown.waitFor();
    const initialCountdown = await countdown.innerText();
    await page.waitForFunction(initial => {
      const text = document.querySelector('[role="dialog"]')?.textContent;
      return text?.includes("expires in") && !text.includes(initial);
    }, initialCountdown);
    const before = commands.length;
    await timed.getByRole("button", { name: "Collapse", exact: true }).click();
    await page.getByRole("button", { name: /Awaiting response.*E2E timeout.*expires in/ }).waitFor();
    const afterTimeout = page.getByRole("dialog", { name: "E2E after timeout", exact: true });
    await afterTimeout.waitFor();
    assert.equal(commands.slice(before).some(command => command.type === "extension_ui_response"), false, "Only the server closes expired requests");
    assert.equal(await afterTimeout.getByText(/expires in/).count(), 0);
    await afterTimeout.getByRole("textbox").fill("Still answerable");
    await page.keyboard.press("Enter");
    await finish("timeout", "Still answerable");

    // setEditorText() replaces the draft (the last call wins, "" clears it), as pi's
    // editor setText() does; pasteToEditor() inserts at the caret, and "" inserts nothing.
    const composer = page.locator("textarea").last();
    const editorText = await start("editor-text");
    assert.equal(await composer.inputValue(), "E2E replaced", "setEditorText replaces the draft");
    await editorText.getByRole("button", { name: "Cancel", exact: true }).click();
    const cleared = page.getByRole("dialog", { name: "E2E editor-text cleared", exact: true });
    await cleared.waitFor();
    assert.equal(await composer.inputValue(), "", "An empty setEditorText clears the draft");
    await cleared.getByRole("button", { name: "Cancel", exact: true }).click();
    const pasted = page.getByRole("dialog", { name: "E2E editor-text pasted", exact: true });
    await pasted.waitFor();
    assert.equal(await composer.inputValue(), "E2E one two", "pasteToEditor inserts at the caret");
    await composer.evaluate((textarea) => textarea.setSelectionRange(0, 3));
    await pasted.getByRole("button", { name: "Cancel", exact: true }).click();
    await finish("editor-text", "false");
    assert.equal(await composer.inputValue(), "E2E one two", "An empty pasteToEditor leaves a selection in place");
    await composer.fill("");
    console.log(`PASS: ${width}px extension keyboard navigation, cancel, draft preservation, server expiry, and editor text`);
  } finally {
    page.off("request", onRequest);
  }
}

/** The dialog's width once its content has stopped asking for more room. */
async function settledWidth(page, dialog) {
  return dialog.evaluate(element => new Promise(resolve => {
    let last = -1;
    let steady = 0;
    const check = () => {
      const width = element.getBoundingClientRect().width;
      steady = width === last ? steady + 1 : 0;
      last = width;
      if (steady >= 5) resolve(width);
      else requestAnimationFrame(check);
    };
    check();
  }));
}

/** Width the dialog may use: the content region minus the overlay's own 20px padding. */
function availableWidth(dialog) {
  return dialog.evaluate(element => element.parentElement.clientWidth - 40);
}

function scrollsSideways(dialog) {
  return dialog.evaluate(element => [...element.querySelectorAll("pre, .markdown-table-wrap")]
    .some(block => block.scrollWidth - block.clientWidth > 1));
}

/**
 * Dialogs fit their code blocks without any hint from the extension (#947): prose keeps
 * the 560px default, code that does not fit makes the dialog just wide enough (or as
 * wide as the screen allows, the code wrapping past that, #1360), and maximize/restore
 * is a per-dialog override.
 */
export async function checkExtensionDialogSizing(page, width) {
  const start = async (mode, name = `E2E ${mode}`) => {
    await page.mouse.move(0, 0);
    await page.locator("[data-minimap-preview-box]").waitFor({ state: "hidden" });
    await page.locator("textarea").last().fill(`/e2e-dialog ${mode}`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const dialog = page.getByRole("dialog", name === null ? undefined : { name, exact: true });
    await dialog.waitFor();
    return dialog;
  };
  const close = async (dialog, mode, result) => {
    await dialog.getByRole("button", { name: mode.startsWith("panel") ? "Close" : "Cancel", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText(`E2E ${mode} result: ${result}`, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "hidden" });
  };

  const prose = await start("prose");
  const proseWidth = await settledWidth(page, prose);
  const available = await availableWidth(prose);
  assert.ok(Math.abs(proseWidth - Math.min(560, available)) <= 1, `Prose keeps the default width, got ${proseWidth}px of ${available}px`);
  await close(prose, "prose", "false");

  const code = await start("code");
  const codeWidth = await settledWidth(page, code);
  assert.ok(codeWidth >= proseWidth, "A code block never makes the dialog narrower");
  assert.ok(codeWidth <= available + 1, "The dialog stays inside the content region");
  if (width > 600) assert.ok(codeWidth > 560, `Code that cannot fit in 560px widens the dialog, got ${codeWidth}px`);
  assert.equal(await scrollsSideways(code), false, "The code block shows whole, or wraps where the screen is the limit");

  // Maximize is a per-dialog override: full width, and restore goes back to the fitted width.
  await code.getByRole("button", { name: "Maximize", exact: true }).click();
  assert.ok(Math.abs((await settledWidth(page, code)) - available) <= 1, "Maximize fills the content region");
  await code.getByRole("button", { name: "Restore size", exact: true }).click();
  assert.equal(await settledWidth(page, code), codeWidth, "Restore returns to the fitted width");
  await close(code, "code", "false");

  // The next dialog starts from its own content, not from the last maximize or fit.
  // Give its result a distinct label: the first prose notice may still be visible, and must
  // neither make the strict locator ambiguous nor satisfy this second command's result check.
  const again = await start("prose-again", "E2E prose");
  assert.ok(Math.abs((await settledWidth(page, again)) - proseWidth) <= 1, "A later dialog does not inherit the previous size");
  await close(again, "prose-again", "false");

  const huge = await start("huge");
  assert.ok(Math.abs((await settledWidth(page, huge)) - available) <= 1, "Content wider than the screen caps at the content region");
  assert.equal(await scrollsSideways(huge), false, "Code wider than the screen wraps instead of scrolling sideways");
  await close(huge, "huge", "false");

  // A custom panel shows its lines whole when they are wider than 920px and the screen allows;
  // where it does not (a phone), the component renders again to the columns the panel holds,
  // as pi's TUI clamps an overlay to its terminal.
  const panel = await start("panel", null);
  await page.waitForFunction(() => {
    const pre = document.querySelector(".extension-custom-panel pre");
    return pre && pre.scrollWidth - pre.clientWidth <= 1;
  });
  const panelWidth = await settledWidth(page, panel);
  const panelAvailable = await availableWidth(panel);
  assert.ok(panelWidth <= panelAvailable + 1, "The panel stays inside the content region");
  assert.equal(await scrollsSideways(panel), false, "The panel shows its lines whole");
  assert.ok(panelWidth >= Math.min(920, panelAvailable) - 1, "The panel is never narrower than before");
  await close(panel, "panel", "closed");

  // Word-wrapped lines end short of the width. The panel is as wide as its lines, so it must
  // report the width it could take, not its own: else each render narrows the next.
  const wrapped = await start("panel-wrap", null);
  const renderedWidth = await wrapped.locator("pre").evaluate((pre) => new Promise((resolve) => {
    const read = () => Number(/^E2E panel-wrap (\d+)/.exec(pre.textContent ?? "")?.[1]);
    let last = read();
    let steady = 0;
    const timer = setInterval(() => {
      const now = read();
      steady = now === last ? steady + 1 : 0;
      last = now;
      if (steady >= 6) { clearInterval(timer); resolve(now); }
    }, 150);
  }));
  if (width > 600) assert.equal(renderedWidth, 118, "A panel with room renders at the width asked for");
  else assert.ok(renderedWidth < 118, `A phone's panel renders narrower, got ${renderedWidth}`);
  assert.equal(await scrollsSideways(wrapped), false, "The wrapped panel shows its lines whole");
  await close(wrapped, "panel-wrap", "closed");

  console.log(`PASS: ${width}px extension dialogs fit their content (prose ${Math.round(proseWidth)}px, code ${Math.round(codeWidth)}px, panel ${Math.round(panelWidth)}px of ${Math.round(available)}px)`);
}
