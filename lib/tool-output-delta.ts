import type { AgentWireEvent, ToolExecutionUpdateWireEvent } from "./agent-events";
import { isRecord } from "./is-record";

/**
 * A running command's output on the event stream, as what changed since the last update.
 *
 * Each `tool_execution_update` carries the tool's whole partial result: for a shell command, the
 * last 2,000 lines or 50 KB of its output, several times a second, of which a line or two is new.
 * A page that asks for it (`?outputDeltas=1`) gets the new text alone and puts the output together
 * before anything else reads the event.
 */

/** The new output is `[start, end)` of the last one the page has, then `append`. */
export interface ToolOutputDelta {
  start: number;
  end: number;
  append: string;
}

/** Long enough that ordinary output has it once; a window that kept less is sent whole. */
const PROBE_CHARS = 256;
/** Output that repeats itself (a progress line) has the probe in many places. */
const MAX_PROBES = 16;

function commonLength(previous: string, start: number, next: string): number {
  const limit = Math.min(previous.length - start, next.length);
  let length = 0;
  while (length < limit && previous.charCodeAt(start + length) === next.charCodeAt(length)) length += 1;
  return length;
}

/** `next` out of `previous`, or null when saying so would save little. */
export function toolOutputDelta(previous: string, next: string): ToolOutputDelta | null {
  // Output only grows at its end and is cut at its start, so `next` begins somewhere in `previous`.
  const probe = next.slice(0, PROBE_CHARS);
  let start = 0;
  let length = commonLength(previous, 0, next);
  for (let tries = 0, at = 0; tries < MAX_PROBES && start + length < previous.length; tries += 1) {
    at = previous.indexOf(probe, at + 1);
    if (at === -1) break;
    const found = commonLength(previous, at, next);
    if (found > length) {
      start = at;
      length = found;
    }
  }
  return length * 2 > next.length ? { start, end: start + length, append: next.slice(length) } : null;
}

/** The text of a partial result that is one plain text block and no more. */
function outputText(partialResult: unknown): string | null {
  if (!isRecord(partialResult) || !Array.isArray(partialResult.content) || partialResult.content.length !== 1) return null;
  const block: unknown = partialResult.content[0];
  return isRecord(block) && block.type === "text" && typeof block.text === "string" && Object.keys(block).length === 2
    ? block.text
    : null;
}

/** The output each running tool has reached on one stream. Both ends keep one, in step. */
class ToolOutputs {
  protected readonly texts = new Map<string, string>();

  /** Notes an update both ends now have. */
  note(update: ToolExecutionUpdateWireEvent): void {
    const text = outputText(update.partialResult);
    if (text === null) this.texts.delete(update.toolCallId);
    else this.texts.set(update.toolCallId, text);
  }

  /** Forgets the output of a call that ended, or of all once the run has. */
  settle(event: AgentWireEvent): void {
    if (event.type === "tool_execution_end") this.texts.delete(event.toolCallId);
    else if (event.type === "agent_end") this.texts.clear();
  }
}

export class ToolOutputEncoder extends ToolOutputs {
  /** The update as it goes out. Call `note()` with the original only once it did: a stream that is
   *  behind drops updates, and the next one is then told against the last the page got. */
  encode(update: ToolExecutionUpdateWireEvent): ToolExecutionUpdateWireEvent {
    const previous = this.texts.get(update.toolCallId);
    const text = outputText(update.partialResult);
    if (previous === undefined || text === null) return update;
    const outputDelta = toolOutputDelta(previous, text);
    if (!outputDelta) return update;
    return { ...update, partialResult: { ...(update.partialResult as object), content: [] }, outputDelta };
  }
}

export class ToolOutputDecoder extends ToolOutputs {
  /** The event with its whole output back; null for a change to an output this stream never sent. */
  decode(event: AgentWireEvent): AgentWireEvent | null {
    if (event.type !== "tool_execution_update") {
      this.settle(event);
      return event;
    }
    const { outputDelta, ...update } = event;
    if (outputDelta) {
      const previous = this.texts.get(update.toolCallId);
      if (previous === undefined) return null;
      const text = previous.slice(outputDelta.start, outputDelta.end) + outputDelta.append;
      update.partialResult = { ...(update.partialResult as object), content: [{ type: "text", text }] };
    }
    this.note(update);
    return update;
  }
}
