// ask_user's web card for Pi Web (ADR 0008). It runs in a sandboxed frame with no network,
// as one self-contained module: no imports, so the shapes in ../answers.ts are copied here.
// Erasable TypeScript only, and nothing newer than old Safari (16.2) parses.

type QuestionOption = { label: string; description?: string; preview?: string };
type Question = { question: string; header?: string; options: QuestionOption[]; multiSelect?: boolean };
type Answer = { selected: string[]; other?: string };
type Details = { questions?: Question[]; answers?: Answer[] | null };

type Card = {
  el: HTMLElement;
  tool: {
    toolCallId: string;
    args: { questions?: Question[] } | undefined;
    status: "running" | "done" | "error";
    result?: { content?: unknown; details?: unknown };
  };
  waiting: boolean;
  done(value: unknown): boolean;
  cancel(): boolean;
};

const CSS = `
.ask { display: flex; flex-direction: column; gap: 8px; }
.tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.tab { font: inherit; font-size: 12px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--border); background: none; color: var(--text-muted); cursor: pointer; }
.tab[aria-selected="true"] { border-color: var(--accent); color: var(--text); background: var(--bg-selected); }
.tab .tick { color: var(--accent); margin-left: 4px; }
.question { font-weight: 600; margin: 0; }
.body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.body.has-preview { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
@media (max-width: 520px) { .body.has-preview { grid-template-columns: minmax(0, 1fr); } }
.options { display: flex; flex-direction: column; gap: 4px; }
.option { display: flex; gap: 8px; align-items: flex-start; width: 100%; box-sizing: border-box; text-align: left; font: inherit; color: var(--text); padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg-panel); cursor: pointer; }
.option:hover { background: var(--bg-hover); }
.option:focus-visible, .other-input:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.option[aria-checked="true"] { border-color: var(--accent); background: var(--bg-selected); }
.mark { flex: none; width: 14px; height: 14px; margin-top: 3px; border: 1.5px solid var(--text-dim); box-sizing: border-box; }
.radio .mark { border-radius: 50%; }
.check .mark { border-radius: 3px; }
.option[aria-checked="true"] .mark { border-color: var(--accent); background: var(--accent); box-shadow: inset 0 0 0 2px var(--bg-panel); }
.text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.label { font-weight: 500; }
.description { color: var(--text-muted); font-size: 12px; }
.key { flex: none; font-family: var(--font-mono); font-size: 11px; color: var(--text-dim); margin-top: 2px; }
.other-input { font: inherit; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 4px; padding: 3px 6px; margin-top: 4px; width: 100%; box-sizing: border-box; }
.preview { margin: 0; padding: 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); font-family: var(--font-mono); font-size: 12px; line-height: 1.45; white-space: pre; overflow: auto; max-height: 320px; color: var(--text); }
.bar { display: flex; gap: 8px; align-items: center; }
.hint { color: var(--text-dim); font-size: 11px; margin-right: auto; }
.button { font: inherit; font-size: 12px; padding: 4px 12px; border-radius: 6px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; }
.button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast, #fff); }
.button:disabled { opacity: 0.5; cursor: default; }
.summary summary { cursor: pointer; color: var(--text-muted); }
.summary summary b { color: var(--text); font-weight: 500; }
.summary dl { margin: 6px 0 0; }
.summary dt { color: var(--text-muted); font-size: 12px; }
.summary dd { margin: 0 0 6px; }
.muted { color: var(--text-muted); }
`;

const OTHER_KEY_LABEL = "Other";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function questionsOf(card: Card): Question[] {
  const details = card.tool.result?.details as Details | undefined;
  const questions = details?.questions ?? card.tool.args?.questions;
  return Array.isArray(questions) ? questions : [];
}

function answerText(answer: Answer | undefined): string {
  if (!answer) return "—";
  const parts = answer.selected.slice();
  if (answer.other) parts.push(`“${answer.other}”`);
  return parts.join(", ");
}

export default function askUserCard(initial: Card) {
  let card = initial;
  const questions = questionsOf(card);
  const picked = questions.map(() => [] as string[]);
  const other = questions.map(() => "");
  let tab = 0;
  // The option whose preview shows: the focused or hovered one, else the picked one.
  let previewIndex: number | null = null;
  let focusAfterRender: number | null = null;
  // Kept across updates, which redraw the card: an expanded summary stays expanded.
  let summaryOpen = false;

  const style = el("style");
  style.textContent = CSS;
  document.head.append(style);

  const answered = (i: number) => picked[i].length > 0 || other[i].trim() !== "";
  const complete = () => questions.every((_, i) => answered(i));
  const answers = (): Answer[] => questions.map((_, i) => {
    const text = other[i].trim();
    return text ? { selected: picked[i].slice(), other: text } : { selected: picked[i].slice() };
  });

  function submit() {
    if (complete()) card.done(answers());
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
    if (!given) {
      card.el.replaceChildren(el("div", "muted", "Declined."));
      return;
    }
    const box = el("details", "summary");
    box.open = summaryOpen;
    box.ontoggle = () => { summaryOpen = box.open; };
    const line = el("summary");
    questions.forEach((question, i) => {
      if (i > 0) line.append(" · ");
      line.append(`${question.header ?? `Q${i + 1}`}: `, el("b", undefined, answerText(given[i])));
    });
    const list = el("dl");
    questions.forEach((question, i) => list.append(el("dt", undefined, question.question), el("dd", undefined, answerText(given[i]))));
    box.append(line, list);
    card.el.replaceChildren(box);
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

    root.append(el("p", "question", question.question));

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
    const input = el("input", "other-input");
    input.type = "text";
    input.placeholder = "Type your own answer";
    input.maxLength = 2000;
    input.value = other[tab];
    input.dataset.index = String(question.options.length);
    input.oninput = () => {
      const before = answered(tab);
      setOther(input.value);
      otherRow.setAttribute("aria-checked", String(input.value.trim() !== ""));
      for (const button of Array.from(options.querySelectorAll<HTMLElement>("button[role]"))) {
        button.setAttribute("aria-checked", String(picked[tab].includes(question.options[Number(button.dataset.index)].label)));
      }
      if (before !== answered(tab)) updateBar();
    };
    otherText.append(input);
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
    root.append(body);

    const bar = el("div", "bar");
    const keys = questions.length > 1 ? "1–9 pick · ←→ questions · Esc cancel" : "1–9 pick · Esc cancel";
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
    const inInput = (event.target as HTMLElement | null)?.tagName === "INPUT";
    if (event.key === "Escape") {
      event.preventDefault();
      if (inInput) (event.target as HTMLElement).blur();
      else card.cancel();
      return;
    }
    if (event.key === "Enter" && (inInput || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (complete()) submit();
      else if (inInput && answered(tab)) advance();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (inInput || event.metaKey || event.ctrlKey || event.altKey) return;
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
      else card.el.querySelector<HTMLInputElement>(".other-input")?.focus();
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
