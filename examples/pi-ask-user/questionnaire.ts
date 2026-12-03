// The questionnaire as a pi TUI component: what the pi CLI shows, and what Pi Web shows in
// its extension panel when the web card cannot load.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, Input, Key, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { type Answer, normalizeAnswers, type Question } from "./answers";

const OTHER = "Other";

export class Questionnaire implements Component {
  private tab = 0;
  private readonly cursor: number[];
  private readonly picked: Set<string>[];
  private readonly other: string[];
  private editing = false;
  private readonly input = new Input();
  private cached: { width: number; lines: string[] } | undefined;

  constructor(
    private readonly questions: readonly Question[],
    private readonly theme: Theme,
    private readonly requestRender: () => void,
    private readonly done: (answers: Answer[] | undefined) => void,
  ) {
    this.cursor = questions.map(() => 0);
    this.picked = questions.map(() => new Set<string>());
    this.other = questions.map(() => "");
    this.input.onSubmit = (value) => this.finishEditing(value);
    this.input.onEscape = () => this.stopEditing();
  }

  private get multi(): boolean {
    return this.questions.length > 1;
  }

  /** The review tab after the questions, only when there are several. */
  private get onReview(): boolean {
    return this.multi && this.tab === this.questions.length;
  }

  private answers(): Answer[] | undefined {
    return normalizeAnswers(
      this.questions,
      this.questions.map((_, i) => ({ selected: [...this.picked[i]], other: this.other[i] })),
    );
  }

  private answered(index: number): boolean {
    return this.picked[index].size > 0 || this.other[index].trim() !== "";
  }

  private refresh(): void {
    this.cached = undefined;
    this.requestRender();
  }

  private submit(): void {
    const answers = this.answers();
    if (answers) this.done(answers);
  }

  /** After a single-select pick: the next unanswered question, else the review, else done. */
  private advance(): void {
    if (!this.multi) {
      this.submit();
      return;
    }
    const next = this.questions.findIndex((_, i) => i > this.tab && !this.answered(i));
    this.tab = next >= 0 ? next : this.questions.length;
  }

  private activate(index: number): void {
    const question = this.questions[this.tab];
    if (index === question.options.length) {
      this.editing = true;
      this.input.focused = true;
      this.input.setValue(this.other[this.tab]);
      return;
    }
    const label = question.options[index].label;
    const picked = this.picked[this.tab];
    if (question.multiSelect) {
      if (picked.has(label)) picked.delete(label);
      else picked.add(label);
      return;
    }
    picked.clear();
    picked.add(label);
    this.other[this.tab] = "";
    this.advance();
  }

  private finishEditing(value: string): void {
    const question = this.questions[this.tab];
    this.other[this.tab] = value.trim();
    this.stopEditing();
    if (!question.multiSelect && this.other[this.tab]) {
      this.picked[this.tab].clear();
      this.advance();
      this.refresh();
    }
  }

  private stopEditing(): void {
    this.editing = false;
    this.input.focused = false;
    this.refresh();
  }

  handleInput(data: string): void {
    if (this.editing) {
      this.input.handleInput(data);
      this.refresh();
      return;
    }
    if (matchesKey(data, Key.escape)) {
      this.done(undefined);
      return;
    }
    if (this.multi && (matchesKey(data, Key.tab) || matchesKey(data, Key.right))) {
      this.tab = (this.tab + 1) % (this.questions.length + 1);
    } else if (this.multi && (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left))) {
      this.tab = (this.tab + this.questions.length) % (this.questions.length + 1);
    } else if (this.onReview) {
      if (matchesKey(data, Key.enter)) this.submit();
    } else {
      const rows = this.questions[this.tab].options.length + 1;
      const digit = Number(data);
      if (matchesKey(data, Key.up)) {
        this.cursor[this.tab] = (this.cursor[this.tab] + rows - 1) % rows;
      } else if (matchesKey(data, Key.down)) {
        this.cursor[this.tab] = (this.cursor[this.tab] + 1) % rows;
      } else if (Number.isInteger(digit) && digit >= 1 && digit <= rows) {
        this.cursor[this.tab] = digit - 1;
        this.activate(digit - 1);
      } else if (matchesKey(data, Key.space)) {
        this.activate(this.cursor[this.tab]);
      } else if (matchesKey(data, Key.enter)) {
        // Enter picks, except in an answered multi-select question, which it leaves.
        if (this.questions[this.tab].multiSelect && this.answered(this.tab)) this.advance();
        else this.activate(this.cursor[this.tab]);
      } else {
        return;
      }
    }
    this.refresh();
  }

  invalidate(): void {
    this.cached = undefined;
  }

  render(width: number): string[] {
    if (this.cached?.width === width) return this.cached.lines;
    const { theme } = this;
    const w = Math.max(20, width);
    const lines: string[] = [];
    const wrap = (text: string, indent = "") => {
      for (const line of wrapTextWithAnsi(text, Math.max(1, w - visibleWidth(indent)))) lines.push(indent + line);
    };

    lines.push(theme.fg("accent", "─".repeat(w)));
    if (this.multi) {
      const tabs = this.questions.map((question, i) => {
        const text = ` ${this.answered(i) ? "■" : "□"} ${question.header} `;
        return i === this.tab ? theme.bg("selectedBg", theme.fg("text", text)) : theme.fg(this.answered(i) ? "success" : "muted", text);
      });
      const review = " ✓ Submit ";
      tabs.push(this.onReview ? theme.bg("selectedBg", theme.fg("text", review)) : theme.fg(this.answers() ? "success" : "dim", review));
      wrap(tabs.join(" "), " ");
      lines.push("");
    }

    if (this.onReview) {
      this.renderReview(wrap);
    } else {
      this.renderQuestion(w, lines, wrap);
    }

    lines.push("");
    const help = this.editing
      ? "Enter save · Esc back"
      : this.onReview
        ? "Enter submit · ←→ questions · Esc cancel"
        : `↑↓ move · ${this.questions[this.tab].multiSelect ? "Space toggle · Enter next" : "Enter pick"}${this.multi ? " · ←→ questions" : ""} · Esc cancel`;
    wrap(theme.fg("dim", help), " ");
    lines.push(theme.fg("accent", "─".repeat(w)));
    this.cached = { width, lines };
    return lines;
  }

  private renderQuestion(w: number, lines: string[], wrap: (text: string, indent?: string) => void): void {
    const { theme } = this;
    const question = this.questions[this.tab];
    const picked = this.picked[this.tab];
    const cursor = this.cursor[this.tab];
    wrap(theme.bold(question.question), " ");
    lines.push("");
    const rows = [...question.options, { label: OTHER, description: "", preview: undefined }];
    rows.forEach((option, i) => {
      const isOther = i === question.options.length;
      const on = isOther ? this.other[this.tab] !== "" : picked.has(option.label);
      const mark = question.multiSelect ? (on ? "[x]" : "[ ]") : on ? "(•)" : "( )";
      const pointer = i === cursor ? theme.fg("accent", "› ") : "  ";
      const text = isOther && this.other[this.tab] ? `${OTHER}: ${this.other[this.tab]}` : option.label;
      wrap(`${pointer}${theme.fg(on ? "accent" : "text", `${mark} ${i + 1}. ${text}`)}`, " ");
      if (option.description) wrap(theme.fg("muted", option.description), "        ");
      if (isOther && this.editing) {
        for (const line of this.input.render(Math.max(10, w - 8))) lines.push(`        ${line}`);
      }
    });
    const preview = question.options[cursor]?.preview;
    if (preview) {
      lines.push("");
      for (const line of preview.split("\n")) {
        lines.push(` ${theme.fg("dim", "│")} ${truncateToWidth(line, Math.max(1, w - 3))}`);
      }
    }
  }

  private renderReview(wrap: (text: string, indent?: string) => void): void {
    const { theme } = this;
    this.questions.forEach((question, i) => {
      const parts = [...this.picked[i]];
      if (this.other[i]) parts.push(`"${this.other[i]}"`);
      const answer = parts.length ? theme.fg("text", parts.join(", ")) : theme.fg("warning", "unanswered");
      wrap(`${theme.fg("muted", `${question.header}: `)}${answer}`, " ");
    });
  }
}
