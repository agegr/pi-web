// How an ask_user call and its result read in the pi CLI's transcript: the question headers,
// then each answer, instead of the call's raw JSON. Pi Web draws its own card and uses neither.

import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import type { Answer, Question } from "./answers";

/** What the result carries for renderers: the questions, and the answers or null when declined. */
export interface AskUserDetails {
  questions: Question[];
  answers: Answer[] | null;
  /** The questions were never shown: no interactive UI. */
  notShown?: true;
  /** The person's optional note from the web card's bottom field (undefined when none). */
  note?: string;
}

function headerOf(question: Partial<Question> | undefined, index: number): string {
  return question?.header?.trim() || `Q${index + 1}`;
}

export function renderCall(args: { questions?: unknown } | undefined, theme: Theme): Text {
  const questions = Array.isArray(args?.questions) ? (args.questions as Partial<Question>[]) : [];
  const headers = questions.map(headerOf).join(" · ");
  return new Text(`${theme.fg("toolTitle", theme.bold("ask_user"))}${headers ? ` ${theme.fg("accent", headers)}` : ""}`, 0, 0);
}

export function renderResult(details: AskUserDetails | undefined, theme: Theme): Text {
  if (!details) return new Text("", 0, 0);
  if (details.notShown) return new Text(theme.fg("muted", "Not shown: no interactive UI"), 0, 0);
  if (!details.answers) return new Text(theme.fg("warning", "Declined"), 0, 0);
  const lines = details.questions.map((question, i) => {
    const answer = details.answers?.[i];
    const parts = [...(answer?.selected ?? [])];
    if (answer?.other) parts.push(`“${answer.other.replace(/\s*\n\s*/g, " ⏎ ")}”`);
    return `${theme.fg("muted", `${headerOf(question, i)}: `)}${parts.join(", ")}`;
  });
  return new Text(lines.join("\n"), 0, 0);
}
