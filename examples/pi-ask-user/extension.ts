// pi-ask-user: an ask_user tool written as Pi Web's ADR 0008 describes. The pi CLI loads this
// file as it is and shows the TUI questionnaire; Pi Web draws web/ask-user.ts instead, and
// the two pi-web/v1 messages below are the only part of it that knows about Pi Web.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type Answer, DECLINED, formatAnswers, normalizeAnswers, type Question, questionsProblem } from "./answers";
import { Questionnaire } from "./questionnaire";

const OptionSchema = Type.Object({
  label: Type.String({ description: "The choice itself, 1 to 5 words" }),
  description: Type.String({ description: "What picking it means, or what it implies" }),
  preview: Type.Optional(
    Type.String({ description: "A code snippet or plain-text mockup shown while this option is focused" }),
  ),
});

const QuestionSchema = Type.Object({
  question: Type.String({ description: "The full question, ending with a question mark" }),
  header: Type.String({ description: "A very short label for the question's tab, at most 12 characters" }),
  options: Type.Array(OptionSchema, {
    minItems: 2,
    maxItems: 4,
    description: "2 to 4 distinct choices. Do not add an \"Other\" choice: the person can always write their own answer",
  }),
  multiSelect: Type.Optional(Type.Boolean({ description: "Let the person pick several options" })),
});

const Parameters = Type.Object({
  questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: 4, description: "1 to 4 questions, asked together" }),
});

/** What the result carries for renderers: the questions, and the answers or null when declined. */
export interface AskUserDetails {
  questions: Question[];
  answers: Answer[] | null;
}

export default function askUser(pi: ExtensionAPI) {
  pi.registerTool({
    name: "ask_user",
    label: "Ask user",
    description:
      "Ask the user up to four multiple-choice questions and wait for the answers. Use it to clarify requirements, "
      + "choose between approaches, or confirm a decision when the choice is theirs to make. The user can always "
      + "answer in their own words instead.",
    parameters: Parameters,

    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const questions: Question[] = params.questions;
      const problem = questionsProblem(questions);
      if (problem) throw new Error(problem);
      // Pi Web binds extensions in RPC mode and draws custom() itself, so the guard is a UI,
      // not ctx.mode "tui". pi's own RPC mode draws none: custom() gives undefined, a decline.
      if (!ctx.hasUI) {
        return { content: [{ type: "text", text: "Questions need an interactive session." }], details: { questions, answers: null } };
      }

      const value = await ctx.ui.custom<Answer[] | undefined>((tui, theme, _keybindings, done) => {
        // Pi Web: its web card answers this request. Sent before the factory's first await.
        pi.events.emit("pi-web/v1/claim-ui", { toolCallId });
        return new Questionnaire(questions, theme, () => tui.requestRender(), done);
      });

      // The card's answer comes from the browser: read it as the TUI's would be.
      const answers = value === undefined ? undefined : normalizeAnswers(questions, value);
      const details: AskUserDetails = { questions, answers: answers ?? null };
      return { content: [{ type: "text", text: answers ? formatAnswers(questions, answers) : DECLINED }], details };
    },
  });

  // Pi Web: draw ask_user's calls with this card, resolved inside this package.
  pi.events.emit("pi-web/v1/tool-card", { tool: "ask_user", entry: "./web/ask-user.ts" });
}
