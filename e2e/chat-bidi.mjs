import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { chromium } from "playwright";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { MarkdownBody } = await jiti.import("../components/MarkdownBody.tsx");
const { I18nProvider } = await jiti.import("../hooks/useI18n.tsx");

const examples = [
  "Review تمام شد. خلاصه: **defect قطعی پیدا نکردم**؛ پیاده‌سازی درسته.",
  "## Findings",
  "**1. Question — alignment آیتم‌های list و cell های table در لیست mixed-language** (`app/globals.css:1380`)",
  "The word «سلام دنیا» is an example, not a direction change.",
  "با گزینه `--help` شروع کنید.  \nEnglish on the next line.",
  "https://example.com سپس فرمان را اجرا کنید.",
  "1. اول `npm install` رو اجرا کن\n2. Then run the tests.",
  "---",
  "1. اول نصب کنید.\n\n2. Then run the tests.",
  "| ستون اول | نام |\n| --- | --- |\n| value | مقدار |",
  "## Bullet ها",
  "- **Bold:** این آیتم با **کلمه‌ی پررنگ** شروع می‌شه و با English تمام می‌شه.\n- `code first`: وقتی آیتم با code شروع بشه، direction باید از متن بعدی تشخیص بده نه از code.\n- English item in a Persian list.",
  "---",
  "- English list introduction.\n\n- *Italic:* این یکی *کج* است و وسطش `inline code` داره.",
  "---",
  "- [ ] English task.\n- [ ] **Test:** این یک تست فارسی است.",
  "---",
  "- www.example.com سپس فرمان را اجرا کنید.",
].join("\n\n");

// Use layout and text ranges: the CSS direction alone does not show the
// paragraph order or where the browser placed its text.
export async function checkChatBidi(page) {
  const markup = renderToStaticMarkup(React.createElement(
    I18nProvider, null, React.createElement(MarkdownBody, null, examples),
  ));
  const positions = await page.evaluate((html) => {
    function textBounds(node, start = 0, end = node.length) {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      return range.getBoundingClientRect();
    }
    function atEdge(block, text, side, count) {
      const box = block.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(block).getPropertyValue(`padding-${side}`));
      const edge = side === "left" ? box.left + padding : box.right - padding;
      const content = text.nodeType === Node.ELEMENT_NODE ? text.getBoundingClientRect() : textBounds(text, 0, count);
      return Math.abs(content[side] - edge) < 2;
    }
    const fixture = document.createElement("div");
    fixture.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;width:min(920px, calc(100vw - 24px))";
    fixture.innerHTML = html;
    document.body.append(fixture);
    try {
      const [review, finding, english, hardBreak, urlParagraph] = fixture.querySelectorAll(".markdown-body > p");
      const [heading, mixedHeading] = fixture.querySelectorAll("h2");
      const flag = hardBreak.querySelector("code").firstChild;
      const [tight, loose] = fixture.querySelectorAll("ol");
      const tightItem = tight.lastElementChild;
      const tightText = tightItem.firstChild;
      const looseText = loose.lastElementChild.querySelector("p");
      const cell = fixture.querySelector("td");
      const [rtlBullets, ltrBullets, taskList, urlList] = fixture.querySelectorAll("ul");
      const urlItem = urlList.firstElementChild;
      const boldItem = rtlBullets.firstElementChild;
      const boldLabel = boldItem.querySelector("strong");
      const codeItem = rtlBullets.children[1];
      const englishItem = rtlBullets.lastElementChild;
      const italicItem = ltrBullets.lastElementChild;
      const task = taskList.lastElementChild;
      return {
        reviewStartsOnRight: atEdge(review, review.firstChild, "right", 6),
        headingStartsOnLeft: atEdge(heading, heading.firstChild, "left"),
        findingStartsOnRight: atEdge(finding, finding.querySelector("strong").firstChild, "right", 1),
        englishStartsOnLeft: atEdge(english, english.firstChild, "left"),
        persianLineStartsOnRight: atEdge(hardBreak, hardBreak.firstChild, "right"),
        englishLineStartsOnLeft: atEdge(hardBreak, hardBreak.lastChild, "left"),
        flagKeepsLeadingDashes: textBounds(flag, 0, 2).left < textBounds(flag, 2, 6).left,
        urlParagraphStartsOnRight: atEdge(urlParagraph, urlParagraph.querySelector("a"), "right"),
        urlItemStartsByRightMarker: urlList.matches(":dir(rtl)") && atEdge(urlItem, urlItem.querySelector("a"), "right"),
        tightItemFollowsMarker: tight.matches(":dir(rtl)") && atEdge(tightItem, tightText, "right"),
        tightItemKeepsPeriodAtEnd: textBounds(tightText, tightText.length - 1).left > textBounds(tightText, 0, 1).left,
        looseItemFollowsMarker: loose.matches(":dir(rtl)") && atEdge(looseText, looseText.firstChild, "right"),
        cellFollowsTable: cell.closest("table").matches(":dir(rtl)") && atEdge(cell, cell.firstChild, "right"),
        mixedHeadingStartsOnRight: atEdge(mixedHeading, mixedHeading.firstChild, "right", 6),
        boldItemStartsOnRight: atEdge(boldItem, boldLabel.firstChild, "right", 4),
        codeItemStartsOnRight: atEdge(codeItem, codeItem.querySelector("code"), "right"),
        englishItemStaysByRightMarker: rtlBullets.matches(":dir(rtl)") && atEdge(englishItem, englishItem.firstChild, "right"),
        looseRtlItemKeepsLeftMarker: ltrBullets.matches(":dir(ltr)")
          && atEdge(italicItem, italicItem.querySelector("p").lastChild, "left"),
        looseRtlItemStartsWithItsLabel: textBounds(italicItem.querySelector("em").firstChild).left
          > textBounds(italicItem.querySelector("p").lastChild).left,
        taskCheckboxKeepsLeftMarker: Math.abs(task.querySelector("input").getBoundingClientRect().left - task.getBoundingClientRect().left) < 2,
      };
    } finally {
      fixture.remove();
    }
  }, markup);
  assert.deepEqual(Object.entries(positions).filter(([, passed]) => !passed).map(([name]) => name), []);
  console.log("PASS: mixed-direction prose, hard breaks, code and containers");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const browser = await chromium.launch({ channel: process.argv[2] });
  try {
    for (const width of [1280, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent("<!doctype html><body></body>");
      await page.addStyleTag({ content: css.replace(/^@import[^;]+;/gm, "") });
      await checkChatBidi(page);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
