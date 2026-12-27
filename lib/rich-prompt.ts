import { AsyncLocalStorage } from "node:async_hooks";
import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import type { ResponseExtension } from "./response-extension";
import { buildResponsePrompt } from "./response-policy";

export const RICH_RESPONSE_PROMPT_EXTENSION_NAME = "pi-web-rich-responses";
export const RICH_RESPONSE_PROMPT_SECTION = "rich_responses";

/**
 * The extensions this session's UI host can declare, read on the server at the
 * moment a rich prompt is prepared. Never sent by the browser.
 */
export interface RichResponsePromptBinding {
  getExtensions(): readonly ResponseExtension[];
}

type RichPromptScope = {
  binding: RichResponsePromptBinding;
  /** One run per prompt: a later run inheriting this async context must not inherit the flag. */
  used: boolean;
};

const richPromptScope = new AsyncLocalStorage<RichPromptScope>();

/**
 * Mark the current direct prompt command as opting into rich responses. The
 * scope is checked by the inline extension below during this SDK prompt call,
 * and is bound to one wrapper through the binding identity so another session
 * or client cannot observe it.
 */
export function withRichResponsePrompt<T>(binding: RichResponsePromptBinding, run: () => T): T {
  return richPromptScope.run({ binding, used: false }, run);
}

/**
 * Append the rich-response instructions through Pi's official
 * `before_agent_start` hook, as a separate system-prompt section. Existing
 * sections and the rest of the prompt stay untouched, the section is recorded
 * in the transcript's structured prompt patches (so the System panel shows what
 * the model saw), and the next run without the capability omits it again.
 */
export function createRichResponsePromptExtension(binding: RichResponsePromptBinding): InlineExtension {
  return {
    name: RICH_RESPONSE_PROMPT_EXTENSION_NAME,
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", (event) => {
        const scope = richPromptScope.getStore();
        if (!scope || scope.binding !== binding || scope.used) return;
        if (event.messageType !== "user") return;
        const options = event.systemPromptOptions;
        if (!options || options.forceSystemPrompt !== undefined) return;
        let prompt: string;
        try {
          prompt = buildResponsePrompt(binding.getExtensions());
        } catch {
          return;
        }
        if (!prompt) return;
        scope.used = true;
        options.sections[RICH_RESPONSE_PROMPT_SECTION] = prompt;
      });
    },
  };
}
