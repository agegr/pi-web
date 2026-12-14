// The questionnaire as a host's own dialogs, one question at a time: for RPC hosts (the VS Code
// pendant, Zed and other ACP clients), which answer pi's select and input dialogs but cannot draw
// a TUI component. The answers have the same shape as the TUI's and the card's.

import { type Answer, OTHER, type Question } from "./answers";

/** The two dialogs this walk needs, as pi's `ctx.ui` has them. */
export interface DialogUi {
  select(title: string, options: string[]): Promise<string | undefined>;
  input(title: string, placeholder?: string): Promise<string | undefined>;
}

/** Longest preview folded into a dialog's title, which has no room beside the options. */
const MAX_PREVIEW_CHARS = 600;

const MULTI_INSTRUCTIONS =
  'Enter the numbers of all that apply, separated by commas (for example "1,3"). '
  + 'Add "; your own words" to say more, or write only your own words.';

/**
 * Asks each question in turn and returns the answers, or undefined when the person dismisses a
 * dialog: that declines the whole questionnaire, as Esc does in the TUI.
 */
export async function askWithDialogs(ui: DialogUi, questions: readonly Question[]): Promise<Answer[] | undefined> {
  const answers: Answer[] = [];
  for (const question of questions) {
    const answer = question.multiSelect ? await askMulti(ui, question) : await askSingle(ui, question);
    if (!answer) return undefined;
    answers.push(answer);
  }
  return answers;
}

function optionLine(question: Question, index: number): string {
  const option = question.options[index];
  return option.description ? `${index + 1}. ${option.label} — ${option.description}` : `${index + 1}. ${option.label}`;
}

function heading(question: Question): string {
  return question.header ? `[${question.header}] ${question.question}` : question.question;
}

function previews(question: Question): string {
  const blocks = question.options.flatMap((option, i) =>
    option.preview ? [`--- ${i + 1}. ${option.label} ---\n${option.preview.slice(0, MAX_PREVIEW_CHARS)}`] : [],
  );
  return blocks.length ? `\n\n${blocks.join("\n\n")}` : "";
}

/** A 1-based option number in `text`, as a 0-based index, or undefined. */
function optionNumber(text: string, count: number): number | undefined {
  if (!/^\d+\.?$/.test(text)) return undefined;
  const index = Number.parseInt(text, 10) - 1;
  return index >= 0 && index < count ? index : undefined;
}

function labelIndex(question: Question, text: string): number | undefined {
  const index = question.options.findIndex((option) => option.label === text);
  return index >= 0 ? index : undefined;
}

async function askSingle(ui: DialogUi, question: Question): Promise<Answer | undefined> {
  const lines = question.options.map((_, i) => optionLine(question, i));
  const otherLine = `${lines.length + 1}. ${OTHER}`;
  for (;;) {
    const reply = await ui.select(`${heading(question)}${previews(question)}`, [...lines, otherLine]);
    if (reply === undefined) return undefined;
    const text = reply.trim();
    if (!text) return undefined;
    // A host returns the line picked; some return its number or label, or let the person type a reply.
    const index = [...lines, otherLine].indexOf(reply) >= 0
      ? [...lines, otherLine].indexOf(reply)
      : optionNumber(text, lines.length + 1) ?? labelIndex(question, text);
    if (index === lines.length) {
      const own = await ui.input(`${heading(question)}\n\n${lines.join("\n")}\n\nYour own answer:`);
      // Cancelling, or leaving it blank, goes back to the options.
      if (own === undefined || !own.trim()) continue;
      return { selected: [], other: own.trim() };
    }
    if (index === undefined) return { selected: [], other: text };
    return { selected: [question.options[index].label] };
  }
}

async function askMulti(ui: DialogUi, question: Question): Promise<Answer | undefined> {
  const lines = question.options.map((_, i) => optionLine(question, i));
  for (;;) {
    const reply = await ui.input(`${heading(question)}\n\n${lines.join("\n")}\n\n${MULTI_INSTRUCTIONS}`, "1,3; your own words");
    if (reply === undefined) return undefined;
    const text = reply.trim();
    // Each question needs an answer: a blank one asks again.
    if (!text) continue;
    const [numbersPart = "", ...rest] = text.split(";");
    const own = rest.join(";").trim();
    const tokens = numbersPart.split(/[,\s]+/).filter(Boolean);
    const indexes = tokens.map((token) => optionNumber(token, lines.length));
    if (tokens.length > 0 && indexes.every((index) => index !== undefined)) {
      const selected = question.options.map((option) => option.label).filter((_, i) => indexes.includes(i));
      return own ? { selected, other: own } : { selected };
    }
    // Not a list of option numbers: the person's own words, kept as they wrote them.
    return { selected: [], other: text };
  }
}
