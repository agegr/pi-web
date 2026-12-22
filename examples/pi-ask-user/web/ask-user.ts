// ask_user's web card for Pi Web (ADR 0008). It runs in a sandboxed frame with no network,
// as one self-contained module: no imports, so the shapes in ../answers.ts are copied here.
// Erasable TypeScript only, and nothing newer than old Safari (16.2) parses. The person's
// optional note below the questions rides the done value wrapped (see parseCardReply there).

type QuestionOption = { label: string; description?: string; preview?: string };
type Question = { question: string; header?: string; options: QuestionOption[]; multiSelect?: boolean };
type Answer = { selected: string[]; other?: string };
type Details = { questions?: Question[]; answers?: Answer[] | null; notShown?: boolean; note?: string };

type Card = {
  el: HTMLElement;
  tool: {
    toolCallId: string;
    args: { questions?: Question[] | string } | undefined;
    status: "running" | "done" | "error";
    result?: { content?: unknown; details?: unknown };
  };
  waiting: boolean;
  done(value: unknown): boolean;
  cancel(): boolean;
};

// The app's --font-mono names web fonts the frame cannot load, and falls through to a
// proportional CJK font before any monospace one: the system's own monospace fonts come first.
const CSS = `
:root { --card-mono: ui-monospace, "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", var(--font-mono); }
.ask { display: flex; flex-direction: column; gap: 10px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { font: inherit; font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border); background: none; color: var(--text-muted); cursor: pointer; transition: background 140ms ease, border-color 140ms ease, color 140ms ease; }
.tab:hover { color: var(--text); }
.tab[aria-selected="true"] { border-color: var(--accent); color: var(--text); background: var(--bg-selected); }
.tab:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.tab .tick { color: var(--success, var(--accent)); margin-left: 4px; }
.stage { display: flex; flex-direction: column; gap: 8px; animation: enter 160ms ease-out; }
@keyframes enter { from { opacity: 0; transform: translateY(3px); } }
.question { font-weight: 600; margin: 0; }
.body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.body.has-preview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
@media (max-width: 520px) { .body.has-preview { grid-template-columns: minmax(0, 1fr); } }
.options { display: flex; flex-direction: column; gap: 6px; }
.option { display: flex; gap: 10px; align-items: flex-start; width: 100%; box-sizing: border-box; text-align: left; font: inherit; color: var(--text); padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg-panel); cursor: pointer; transition: background 140ms ease, border-color 140ms ease; }
.option:hover { background: var(--bg-hover); }
.option:focus-visible, .other-input:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.option[aria-checked="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--bg-panel)); }
.mark { position: relative; flex: none; width: 16px; height: 16px; margin-top: 2px; border: 1.5px solid var(--text-dim); box-sizing: border-box; transition: border-color 140ms ease, background 140ms ease; }
.radio .mark { border-radius: 50%; }
.check .mark { border-radius: 4px; }
.mark::after { content: ""; position: absolute; transform: scale(0); transition: transform 140ms ease-out; }
.radio .mark::after { inset: 3px; border-radius: 50%; background: var(--accent-contrast, #fff); }
.check .mark::after { left: 4px; top: 1px; width: 4px; height: 8px; border: solid var(--accent-contrast, #fff); border-width: 0 2px 2px 0; transform: rotate(45deg) scale(0); }
[aria-checked="true"] > .mark { border-color: var(--accent); background: var(--accent); }
.radio[aria-checked="true"] .mark::after { transform: scale(1); }
.check[aria-checked="true"] .mark::after { transform: rotate(45deg) scale(1); }
.text { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.label { font-weight: 500; }
.description { color: var(--text-muted); font-size: 12px; }
.key { flex: none; min-width: 18px; text-align: center; font-family: var(--card-mono); font-size: 11px; color: var(--text-dim); border: 1px solid var(--border); border-radius: 4px; margin-top: 1px; }
.other-input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; margin-top: 4px; width: 100%; box-sizing: border-box; display: block; resize: none; overflow-y: hidden; line-height: 1.45; }
.preview { margin: 0; padding: 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg); font-family: var(--card-mono); font-size: 12px; line-height: 1.45; white-space: pre; overflow: auto; max-height: 320px; color: var(--text); }
.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.hint { color: var(--text-dim); font-size: 11px; margin-right: auto; }
.button { font: inherit; font-size: 12px; padding: 5px 14px; border-radius: 8px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; transition: background 140ms ease, opacity 140ms ease; }
.button:hover:not(:disabled) { background: var(--bg-hover); }
.button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast, #fff); }
.button.primary:hover:not(:disabled) { background: var(--accent-hover, var(--accent)); }
.button:disabled { opacity: 0.45; cursor: default; }
@media (hover: none) { .key, .hint { display: none; } .bar .button { flex: 1; padding: 8px 14px; } }
.declined { display: flex; gap: 8px; color: var(--text-muted); margin-bottom: 8px; }
.declined .state { color: var(--text-dim); font-weight: 600; }
.review { display: flex; flex-direction: column; gap: 12px; }
.review-item { display: flex; flex-direction: column; gap: 4px; }
.review-option { display: flex; gap: 10px; align-items: flex-start; padding: 0 10px; color: var(--text-muted); }
.review-option[aria-checked="true"] { color: var(--text); }
.review-option[aria-checked="true"] .label { font-weight: 600; }
.review-own { white-space: pre-wrap; }
.muted { color: var(--text-muted); }
.note { display: flex; flex-direction: column; gap: 3px; }
.note-label { color: var(--text-muted); font-size: 11px; }
.note-input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; width: 100%; box-sizing: border-box; font-size: 12px; line-height: 1.5; resize: none; overflow-y: hidden; min-height: 46px; }
.note-input:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.asked { margin: 10px 0 0; padding-left: 10px; border-left: 2px solid var(--border); }
.asked dt { color: var(--text-muted); font-size: 12px; }
.asked dd { margin: 0 0 4px; color: var(--text-dim); font-size: 12px; white-space: pre-wrap; }
@media (prefers-reduced-motion: reduce) { .ask * { animation: none !important; transition: none !important; } }
`;

const OTHER_KEY_LABEL = "Other";
/** The tallest a multiline field (own answer, note) grows, in pixels; longer text scrolls inside it. */
const MAX_FIELD_HEIGHT = 200;
const MAX_NOTE_CHARS = 2000;

/**
 * Fit a multiline field to its content, up to the cap, then let it scroll.
 * The border counts in the box height (border-box) while scrollHeight leaves it out, so it is
 * added back: without it one line overflows by the border's 2px and shows a scrollbar.
 */
function fitField(field: HTMLTextAreaElement, maxHeight = MAX_FIELD_HEIGHT): void {
  field.style.height = "auto";
  const border = field.offsetHeight - field.clientHeight;
  const height = field.scrollHeight + border;
  field.style.height = `${Math.min(height, maxHeight)}px`;
  field.style.overflowY = height > maxHeight ? "auto" : "hidden";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function questionsOf(card: Card): Question[] {
  const details = card.tool.result?.details as Details | undefined;
  let questions: unknown = details?.questions ?? card.tool.args?.questions;
  // Some models send the list as a JSON string; the extension decodes it the same way.
  if (typeof questions === "string") {
    try {
      questions = JSON.parse(questions);
    } catch {
      questions = [];
    }
  }
  return Array.isArray(questions) ? (questions as Question[]).map((question) => ({ ...question, options: optionsOf(question.options) })) : [];
}

function optionsOf(options: unknown): QuestionOption[] {
  if (typeof options === "string") {
    try {
      options = JSON.parse(options);
    } catch {
      return [];
    }
  }
  return Array.isArray(options) ? options : [];
}

export default function askUserCard(initial: Card) {
  let card = initial;
  const questions = questionsOf(card);
  const picked = questions.map(() => [] as string[]);
  const other = questions.map(() => "");
  /** The person's optional note from the card's bottom field; rides the done value. */
  let note = "";
  let tab = 0;
  // The option whose preview shows: the focused or hovered one, else the picked one.
  let previewIndex: number | null = null;
  let focusAfterRender: number | null = null;
  // The question last drawn, so a redraw of the same one does not ease in again.
  let shownTab = -1;

  const style = el("style");
  style.textContent = CSS;
  document.head.append(style);

  const answered = (i: number) => picked[i].length > 0 || other[i].trim() !== "";
  const complete = () => questions.every((_, i) => answered(i));
  const answers = (): Answer[] => questions.map((_, i) => {
    const text = other[i].trim();
    return text ? { selected: picked[i].slice(), other: text } : { selected: picked[i].slice() };
  });

  /** The done value: plain answers when no note, the wrapped shape the extension unwraps. */
  function submit() {
    if (!complete()) return;
    const trimmed = note.trim().slice(0, MAX_NOTE_CHARS);
    card.done(trimmed ? { answers: answers(), note: trimmed } : answers());
  }

  /** After a single-select pick: the next unanswered question, or the answer when it was the last. */
  function advance() {
    if (questions.length === 1) {
      submit();
      return;
    }
    const next = questions.findIndex((_, i) => i > tab && !answered(i));
    if (next >= 0) {
      tab = next;
      previewIndex = null;
      focusAfterRender = 0;
    }
    render();
  }

  function pick(index: number) {
    const question = questions[tab];
    const label = question.options[index].label;
    if (question.multiSelect) {
      const at = picked[tab].indexOf(label);
      if (at >= 0) picked[tab].splice(at, 1);
      else picked[tab] = question.options.map((option) => option.label).filter((l) => l === label || picked[tab].includes(l));
      focusAfterRender = index;
      render();
      return;
    }
    picked[tab] = [label];
    other[tab] = "";
    focusAfterRender = index;
    advance();
  }

  function setOther(value: string) {
    other[tab] = value;
    if (!questions[tab].multiSelect && value.trim()) picked[tab] = [];
  }

  function renderSummary() {
    const details = card.tool.result?.details as Details | undefined;
    const given = details?.answers;
    if (card.tool.status === "error") {
      const content = card.tool.result?.content;
      const text = Array.isArray(content) ? content.map((block: { text?: string }) => block.text ?? "").join("\n") : "";
      card.el.replaceChildren(el("div", "muted", text || "The questions could not be asked."));
      return;
    }
    if (!given && details?.notShown) {
      card.el.replaceChildren(el("div", "muted", "Not shown: no interactive UI."));
      return;
    }
    // Every question with all its options and the ones picked, so what was asked stays readable
    // after the answer. Pi Web folds the card itself, so nothing here folds again.
    const root = el("div");
    if (!given) {
      const declined = el("div", "declined");
      declined.append(el("span", "state", "✕"), "Declined");
      root.append(declined);
    }
    // The rows of the question as it was asked, the same marks (round for one pick, square for
    // several), filled where picked: the card's two states read as one card.
    const list = el("div", "review");
    questions.forEach((question, i) => {
      const answer = given?.[i];
      const item = el("div", "review-item");
      item.append(el("p", "question", question.question));
      const row = (label: string, checked: boolean, own?: string) => {
        const line = el("div", `review-option ${question.multiSelect ? "check" : "radio"}`);
        line.setAttribute("role", question.multiSelect ? "checkbox" : "radio");
        line.setAttribute("aria-checked", String(checked));
        line.setAttribute("aria-disabled", "true");
        const text = el("span", "text");
        text.append(el("span", "label", label));
        if (own) text.append(el("span", "review-own", own));
        line.append(el("span", "mark"), text);
        item.append(line);
      };
      for (const option of question.options) row(option.label, !!answer?.selected.includes(option.label));
      // Own words sit under "Other", as they were written in the field there.
      if (answer?.other) row(OTHER_KEY_LABEL, true, answer.other);
      list.append(item);
    });
    root.append(list);
    // The note is part of the recap: a summary that hid it read as "my note was lost".
    if (details?.note) {
      const noteList = el("dl", "asked");
      noteList.append(el("dt", undefined, "Notes"), el("dd", undefined, details.note));
      root.append(noteList);
    }
    card.el.replaceChildren(root);
  }

  function renderPending() {
    // Running, but the request is not (or no longer) this card's: show what is being asked.
    const list = el("dl");
    for (const question of questions) {
      list.append(el("dt", undefined, question.question), el("dd", "muted", question.options.map((o) => o.label).join(" · ")));
    }
    card.el.replaceChildren(list);
  }

  function render() {
    if (card.tool.result) return renderSummary();
    if (!card.waiting) return renderPending();
    if (questions.length === 0) return card.el.replaceChildren(el("div", "muted", "No questions."));

    const question = questions[tab];
    const root = el("div", "ask");

    if (questions.length > 1) {
      const tabs = el("div", "tabs");
      tabs.setAttribute("role", "tablist");
      questions.forEach((item, i) => {
        const button = el("button", "tab", item.header ?? `Q${i + 1}`);
        button.type = "button";
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(i === tab));
        if (answered(i)) button.append(el("span", "tick", "✓"));
        button.onclick = () => { tab = i; previewIndex = null; focusAfterRender = 0; render(); };
        tabs.append(button);
      });
      root.append(tabs);
    }

    // The question and its options: drawn again on each render, eased in only when the question changes.
    const stage = el("div", "stage");
    if (tab === shownTab) stage.style.animation = "none";
    shownTab = tab;
    stage.append(el("p", "question", question.question));

    const options = el("div", "options");
    options.setAttribute("role", question.multiSelect ? "group" : "radiogroup");
    options.setAttribute("aria-label", question.question);
    const kind = question.multiSelect ? "check" : "radio";
    question.options.forEach((option, i) => {
      const button = el("button", `option ${kind}`);
      button.type = "button";
      button.setAttribute("role", question.multiSelect ? "checkbox" : "radio");
      button.setAttribute("aria-checked", String(picked[tab].includes(option.label)));
      button.dataset.index = String(i);
      const text = el("span", "text");
      text.append(el("span", "label", option.label));
      if (option.description) text.append(el("span", "description", option.description));
      button.append(el("span", "mark"), text, el("span", "key", String(i + 1)));
      button.onclick = () => pick(i);
      const showPreview = () => {
        if (previewIndex === i) return;
        previewIndex = i;
        updatePreview();
      };
      button.onfocus = showPreview;
      button.onmouseenter = showPreview;
      options.append(button);
    });

    // "Other": the person's own words, always offered, never one of the model's options.
    const otherRow = el("label", `option ${kind}`);
    otherRow.setAttribute("aria-checked", String(other[tab].trim() !== ""));
    const otherText = el("span", "text");
    otherText.append(el("span", "label", OTHER_KEY_LABEL));
    // Several lines are allowed: Shift+Enter starts a new one, Enter moves on or submits.
    const input = el("textarea", "other-input");
    input.rows = 1;
    input.placeholder = "Type your own answer";
    input.maxLength = 2000;
    input.value = other[tab];
    input.dataset.index = String(question.options.length);
    // Grows with its lines up to the cap, then scrolls (shared with the note field).
    input.oninput = () => {
      fitField(input);
      const before = answered(tab);
      setOther(input.value);
      otherRow.setAttribute("aria-checked", String(input.value.trim() !== ""));
      for (const button of Array.from(options.querySelectorAll<HTMLElement>("button[role]"))) {
        button.setAttribute("aria-checked", String(picked[tab].includes(question.options[Number(button.dataset.index)].label)));
      }
      if (before !== answered(tab)) updateBar();
    };
    otherText.append(input);
    requestAnimationFrame(() => fitField(input));
    otherRow.append(el("span", "mark"), otherText, el("span", "key", String(question.options.length + 1)));
    options.append(otherRow);

    const body = el("div", "body");
    body.append(options);
    const hasPreview = question.options.some((option) => option.preview);
    const preview = el("pre", "preview");
    if (hasPreview) {
      body.classList.add("has-preview");
      body.append(preview);
    }
    function updatePreview() {
      if (!hasPreview) return;
      const pickedIndex = question.options.findIndex((option) => picked[tab].includes(option.label) && option.preview);
      const index = previewIndex !== null && question.options[previewIndex]?.preview ? previewIndex
        : pickedIndex >= 0 ? pickedIndex
          : question.options.findIndex((option) => option.preview);
      preview.textContent = question.options[index]?.preview ?? "";
    }
    updatePreview();
    stage.append(body);
    root.append(stage);

    // The person's note: supplements the picks without replacing them, always offered.
    const noteWrap = el("label", "note");
    noteWrap.append(el("span", "note-label", "Notes (optional)"));
    const noteArea = el("textarea", "note-input");
    noteArea.maxLength = MAX_NOTE_CHARS;
    noteArea.rows = 2;
    noteArea.placeholder = "Add context, adjust what the options mean, or answer beyond them…";
    noteArea.value = note;
    noteArea.oninput = () => { note = noteArea.value; fitField(noteArea); };
    noteWrap.append(noteArea);
    root.append(noteWrap);
    // Each render recreates the field: fit it again so an existing note keeps its height.
    requestAnimationFrame(() => fitField(noteArea));

    const bar = el("div", "bar");
    // The number keys are the ones on the rows above: the options, then Other.
    const choose = `Press 1–${question.options.length + 1} to choose`;
    const keys = questions.length > 1 ? `${choose} · ← → between questions · Esc to cancel` : `${choose} · Esc to cancel`;
    bar.append(el("span", "hint", keys));
    const cancel = el("button", "button", "Cancel");
    cancel.type = "button";
    cancel.onclick = () => card.cancel();
    const send = el("button", "button primary", "Submit");
    send.type = "button";
    send.onclick = submit;
    function updateBar() {
      send.disabled = !complete();
      const tick = root.querySelectorAll<HTMLElement>(".tab")[tab];
      if (tick && answered(tab) !== !!tick.querySelector(".tick")) {
        if (answered(tab)) tick.append(el("span", "tick", "✓"));
        else tick.querySelector(".tick")?.remove();
      }
    }
    bar.append(cancel, send);
    root.append(bar);
    updateBar();

    card.el.replaceChildren(root);
    if (focusAfterRender !== null) {
      const target = root.querySelector<HTMLElement>(`[data-index="${focusAfterRender}"]`);
      focusAfterRender = null;
      target?.focus();
    }
  }

  function moveFocus(step: number) {
    const rows = Array.from(card.el.querySelectorAll<HTMLElement>(".options [data-index]"));
    if (rows.length === 0) return;
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length;
    rows[next].focus();
  }

  function onKey(event: KeyboardEvent) {
    if (!card.waiting || card.tool.result || questions.length === 0) return;
    // Enter that confirms an IME composition (Chinese, Japanese, …) is the input method's, not ours.
    if (event.isComposing || event.keyCode === 229) return;
    const target = event.target as HTMLElement | null;
    const inInput = target?.tagName === "TEXTAREA" && !target.classList.contains("note-input");
    const inNote = target?.classList.contains("note-input") ?? false;
    if (event.key === "Escape") {
      event.preventDefault();
      if (inInput || inNote) (event.target as HTMLElement).blur();
      else card.cancel();
      return;
    }
    if (event.key === "Enter" && inInput && event.shiftKey) return;
    // Plain Enter keeps its newline inside the note; Ctrl/Cmd+Enter submits from anywhere.
    if (event.key === "Enter" && inNote && !(event.metaKey || event.ctrlKey)) return;
    if (event.key === "Enter" && (inInput || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (complete()) submit();
      else if (inInput && answered(tab)) advance();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (inNote) return; // the caret moves through the note's lines
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (inInput || inNote || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.key === "ArrowRight" || event.key === "ArrowLeft") && questions.length > 1) {
      event.preventDefault();
      tab = (tab + (event.key === "ArrowRight" ? 1 : questions.length - 1)) % questions.length;
      previewIndex = null;
      focusAfterRender = 0;
      render();
      return;
    }
    const digit = Number(event.key);
    const question = questions[tab];
    if (Number.isInteger(digit) && digit >= 1 && digit <= question.options.length + 1) {
      event.preventDefault();
      if (digit <= question.options.length) pick(digit - 1);
      else card.el.querySelector<HTMLTextAreaElement>(".other-input")?.focus();
    }
  }

  // Pi Web focuses the frame once the card is ready; a focus() made before that did not take.
  function onFrameFocus() {
    if (card.waiting && !card.tool.result && document.activeElement === document.body) {
      card.el.querySelector<HTMLElement>(".options [data-index]")?.focus();
    }
  }

  document.addEventListener("keydown", onKey);
  window.addEventListener("focus", onFrameFocus);
  focusAfterRender = card.waiting ? 0 : null;
  render();

  return {
    update(next: Card) {
      const wasWaiting = card.waiting;
      card = next;
      if (card.waiting && !wasWaiting) focusAfterRender = 0;
      render();
    },
    dispose() {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("focus", onFrameFocus);
      style.remove();
    },
  };
}
