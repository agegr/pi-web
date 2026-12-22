// pi-ask-user: an ask_user tool for pi. The pi CLI shows the TUI questionnaire, an RPC host
// (VS Code, Zed) its own dialogs, and Pi Web draws web/ask-user.ts as a card (ADR 0008); the
// two pi-web/v1 messages below are the only part of it that knows about Pi Web.

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import {
  type Answer,
  type CardReply,
  DECLINED,
  formatAnswers,
  NOT_SHOWN,
  parseCardReply,
  prepareArguments,
  type Question,
  questionsProblem,
} from "./answers";
import { askWithDialogs } from "./dialogs";
import { hintOnce } from "./first-run";
import { Questionnaire } from "./questionnaire";
import { type AskUserDetails, renderCall, renderResult } from "./render";

export type { AskUserDetails } from "./render";

export const TOOL_NAME = "ask_user";

/** Reported as pi's blocked status (OSC 7501) while the questions wait: never the questions themselves. */
const WAITING = { kind: "question" as const, message: "Waiting for your answer" };

const OptionSchema = Type.Object({
  label: Type.String({
    description: "The choice itself, 1 to 5 words. On the option you recommend, if any, end it with \"(Recommended)\" in the user's language",
  }),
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
  multiSelect: Type.Optional(
    Type.Boolean({ description: "Let the person pick several options; phrase the question so it says several may apply" }),
  ),
});

const Parameters = Type.Object({
  questions: Type.Array(QuestionSchema, { minItems: 1, maxItems: 4, description: "1 to 4 questions, asked together" }),
});

export default function askUser(pi: ExtensionAPI) {
  pi.registerTool({
    name: TOOL_NAME,
    label: "Ask user",
    description:
      "Ask the user up to four multiple-choice questions and wait for the answers. Use it when a request is "
      + "ambiguous or underspecified and the answer changes what you do next: unclear requirements, a choice "
      + "between approaches with real trade-offs, or a preference only the user can state. Give each question 2 to "
      + "4 concrete options with a short description of what each implies, and a preview (a code snippet or a "
      + "plain-text mockup) where seeing it helps the choice. If one option is your recommendation, list it first and "
      + "end its label with \"(Recommended)\". Write the questions, headers and options in the language the user writes "
      + "in. Make each question stand on its own: the user may see only the questions, so name what you are asking "
      + "about in the question itself. The user can always answer in their own words instead. If they decline, stop "
      + "and wait for them; do not ask again or guess. Do not use it for facts you can find out yourself, for choices "
      + "with a conventional default, or to ask permission for routine steps.",
    promptSnippet: "Ask the user multiple-choice questions when a request is ambiguous and the choice is theirs",
    promptGuidelines: [
      "Use ask_user instead of guessing when a request is ambiguous and the answer changes what you do; ask related questions together in one call.",
      "Use ask_user only for decisions that are the user's to make, not for facts you can find out with your other tools.",
      "Write ask_user's questions and options in the user's language, and mark the option you recommend, if any, as described in the tool.",
    ],
    parameters: Parameters,
    // It waits for a person, so the model calls it and a codemode script never does: a script's
    // nested call has no card or panel of its own to answer in.
    exposure: "model-only",
    prepareArguments: (args) => prepareArguments(args) as Static<typeof Parameters>,
    renderCall: (args, theme) => renderCall(args, theme),
    renderResult: (result, _options, theme) => renderResult(result.details as AskUserDetails | undefined, theme),

    async execute(toolCallId, params, signal, _onUpdate, ctx) {
      const questions: Question[] = params.questions;
      const problem = questionsProblem(questions);
      if (problem) throw new Error(problem);

      let value: Answer[] | CardReply | undefined;
      if (ctx.hasUI && ctx.mode === "tui") {
        value = await ctx.ui.custom<Answer[] | CardReply | undefined>(
          (tui, theme, _keybindings, done) => {
            // Pi Web: its web card answers this request. Sent before the factory's first await.
            pi.events.emit("pi-web/v1/claim-ui", { toolCallId });
            return new Questionnaire(tui, questions, theme, done);
          },
          { blocked: WAITING },
        );
      } else if (ctx.hasUI && ctx.mode === "rpc") {
        // RPC hosts (VS Code, Zed) answer pi's own dialogs but draw no TUI component.
        value = await askWithDialogs(
          {
            select: (title, options) => ctx.ui.select(title, options, { signal }),
            input: (title, placeholder) => ctx.ui.input(title, placeholder, { signal }),
          },
          questions,
        );
      } else {
        const details: AskUserDetails = { questions, answers: null, notShown: true };
        return { content: [{ type: "text", text: NOT_SHOWN }], details };
      }

      // The card's answer comes from the browser: read it as the TUI's would be. The web card
      // wraps the answers with its bottom note; the TUI questionnaire resolves a plain array.
      const reply = value === undefined ? undefined : parseCardReply(questions, value);
      const answers = reply?.answers;
      const details: AskUserDetails = { questions, answers: answers ?? null };
      if (answers && reply?.note) details.note = reply.note;
      return {
        content: [{ type: "text", text: answers ? formatAnswers(questions, answers, reply?.note) : DECLINED }],
        details,
      };
    },
  });

  // A run with no one to answer (pi -p, a JSON-mode script) never offers the tool to the model.
  // Put back only what this took away, so a session that turned the tool off keeps it off.
  let hiddenHere = false;
  pi.on("before_agent_start", (_event, ctx) => {
    const active = pi.getActiveTools();
    if (!ctx.hasUI && active.includes(TOOL_NAME)) {
      pi.setActiveTools(active.filter((name) => name !== TOOL_NAME));
      hiddenHere = true;
    } else if (ctx.hasUI && hiddenHere) {
      if (!active.includes(TOOL_NAME)) pi.setActiveTools([...active, TOOL_NAME]);
      hiddenHere = false;
    }
  });

  // A small decision to try the tool on, asked for only when the person runs the command.
  pi.registerCommand("ask-user-demo", {
    description: "See ask_user: the agent asks you a few questions before it plans",
    handler: async (_args, ctx) => {
      if (!ctx.isIdle()) {
        ctx.ui.notify("Wait for the agent to finish, then run /ask-user-demo again.", "warning");
        return;
      }
      pi.sendUserMessage(DEMO_PROMPT);
    },
  });

  hintOnce(pi, "pi-ask-user", "ask_user is installed: run /ask-user-demo to have the agent ask you a few questions.");

  // Pi Web: draw ask_user's calls with this card, resolved inside this package.
  pi.events.emit("pi-web/v1/tool-card", { tool: TOOL_NAME, entry: "./web/ask-user.ts" });
}

const DEMO_PROMPT = [
  "Let's try the ask_user tool. I want a small command-line todo app.",
  "Before you plan anything, call ask_user once with three questions: which language to write it in (each option's preview a few lines of its code),",
  "where the todos are stored, and which extra features I want (several may apply).",
  "Then reply with a five-line plan based on my answers. Do not create or edit any files.",
].join(" ");
