import { sendAgentCommand } from "./agent-client";

/** What the page hands an open custom UI: a key for its component, its web card's message or answer. */
export type CustomUiInput =
  | { type: "extension_ui_input"; id: string; data: string }
  | { type: "custom_ui_message"; id: string; message: unknown }
  | { type: "custom_ui_result"; id: string; value: unknown };

/** A request a dropped connection never answers holds back what follows it for this long. */
const INPUT_TIMEOUT_MS = 15_000;

/**
 * Sends each custom UI its input in the order given. Requests on the way together can overtake
 * each other, so a UI has one at a time, and the next carries all that was given meanwhile: as a
 * list, since pi's components match a whole input against a key. A failed request is not sent
 * again: its input may have arrived.
 */
export function createCustomUiInputQueue(): (sessionId: string, input: CustomUiInput) => void {
  const waiting = new Map<string, CustomUiInput[]>();

  const send = async (sessionId: string, inputs: CustomUiInput[]) => {
    // A controller and a timer: no AbortSignal.timeout on Safari 16.2.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), INPUT_TIMEOUT_MS);
    try {
      await sendAgentCommand(
        sessionId,
        inputs.length === 1 ? inputs[0] : { type: "custom_ui_inputs", inputs },
        { signal: controller.signal },
      );
    } catch (e) {
      console.error("Failed to send extension custom UI input:", e);
    } finally {
      clearTimeout(timer);
    }
  };

  return async (sessionId, input) => {
    const queue = waiting.get(input.id);
    if (queue) {
      queue.push(input);
      return;
    }
    const inputs = [input];
    waiting.set(input.id, inputs);
    while (inputs.length > 0) await send(sessionId, inputs.splice(0));
    waiting.delete(input.id);
  };
}
