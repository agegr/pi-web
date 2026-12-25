import type { AgentWireEvent, ToolExecutionUpdateWireEvent } from "./agent-events";
import { CODEMODE_TOOL_NAME } from "./codemode-view";
import { isRecord } from "./is-record";

/**
 * A running command's output on the event stream, as what changed since the last update.
 *
 * Each `tool_execution_update` carries the tool's whole partial result: for a shell command, the
 * last 2,000 lines or 50 KB of its output, several times a second, of which a line or two is new.
 * A page that asks for it (`?outputDeltas=1`) gets the new text alone and puts the output together
 * before anything else reads the event.
 *
 * A codemode script's update carries every call it made so far (`details.calls`), each time one
 * starts or ends, of which that one is new. A page that asks for it (`&callDeltas=1`) gets the
 * calls that changed.
 */

/** The new output is `[start, end)` of the last one the page has, then `append`. */
export interface ToolOutputDelta {
  start: number;
  end: number;
  append: string;
}

/** The new list is `length` calls: those of `changed` at their index, the rest the last list's from `start` on. */
export interface ToolCallsDelta {
  start: number;
  length: number;
  changed: [index: number, call: unknown][];
}

type FlatCall = Record<string, unknown>;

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

/** The calls a codemode update lists and how many earlier ones it left out, or null for another shape. */
function listedCalls(update: ToolExecutionUpdateWireEvent): { calls: FlatCall[]; omitted: number } | null {
  if (update.toolName !== CODEMODE_TOOL_NAME || !isRecord(update.partialResult)) return null;
  const { details } = update.partialResult;
  if (!isRecord(details) || !Array.isArray(details.calls)) return null;
  const { calls, omittedCalls: omitted = 0 } = details;
  if (typeof omitted !== "number") return null;
  // Only flat records are compared below; pi's calls hold nothing else.
  const flat = (call: unknown): call is FlatCall => isRecord(call)
    && Object.values(call).every((value) => typeof value !== "object" || value === null);
  return calls.every(flat) ? { calls, omitted } : null;
}

function isSameCall(a: FlatCall | undefined, b: FlatCall): boolean {
  if (!a) return false;
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => key in a && a[key] === b[key]);
}

function withCalls(partialResult: unknown, calls: unknown[]): unknown {
  const result = partialResult as { details: object };
  return { ...result, details: { ...result.details, calls } };
}

/** The output each running tool has reached on one stream. Both ends keep one, in step. */
class ToolOutputs {
  protected readonly texts = new Map<string, string>();
  protected readonly calls = new Map<string, { calls: FlatCall[]; omitted: number }>();

  /** Notes an update both ends now have. */
  note(update: ToolExecutionUpdateWireEvent): void {
    const text = outputText(update.partialResult);
    if (text === null) this.texts.delete(update.toolCallId);
    else this.texts.set(update.toolCallId, text);
    const listed = listedCalls(update);
    if (!listed) this.calls.delete(update.toolCallId);
    // Copies: a tool may go on changing the records it published.
    else this.calls.set(update.toolCallId, { ...listed, calls: listed.calls.map((call) => ({ ...call })) });
  }

  /** Forgets the output of a call that ended, or of all once the run has. */
  settle(event: AgentWireEvent): void {
    if (event.type === "tool_execution_end") {
      this.texts.delete(event.toolCallId);
      this.calls.delete(event.toolCallId);
    } else if (event.type === "agent_end") {
      this.texts.clear();
      this.calls.clear();
    }
  }
}

export class ToolOutputEncoder extends ToolOutputs {
  /** The update as it goes out. Call `note()` with the original only once it did: a stream that is
   *  behind drops updates, and the next one is then told against the last the page got.
   *  `callDeltas`: the page puts a codemode script's calls together too. */
  encode(update: ToolExecutionUpdateWireEvent, callDeltas = false): ToolExecutionUpdateWireEvent {
    if (callDeltas) {
      const callsDelta = this.callsDelta(update);
      if (callsDelta) return { ...update, partialResult: withCalls(update.partialResult, []), callsDelta };
    }
    const previous = this.texts.get(update.toolCallId);
    const text = outputText(update.partialResult);
    if (previous === undefined || text === null) return update;
    const outputDelta = toolOutputDelta(previous, text);
    if (!outputDelta) return update;
    return { ...update, partialResult: { ...(update.partialResult as object), content: [] }, outputDelta };
  }

  /** The update's calls out of the last ones the page got, or null when saying so would save little. */
  private callsDelta(update: ToolExecutionUpdateWireEvent): ToolCallsDelta | null {
    const previous = this.calls.get(update.toolCallId);
    const listed = previous && listedCalls(update);
    if (!listed) return null;
    // A long list drops its oldest calls: the same call is that much earlier in it.
    const start = listed.omitted - previous.omitted;
    if (start < 0) return null;
    const changed = listed.calls.flatMap((call, index): [number, FlatCall][] => (
      isSameCall(previous.calls[start + index], call) ? [] : [[index, call]]
    ));
    return changed.length * 2 >= listed.calls.length ? null : { start, length: listed.calls.length, changed };
  }
}

export class ToolOutputDecoder extends ToolOutputs {
  /** The event with its whole output back; null for a change to an output this stream never sent. */
  decode(event: AgentWireEvent): AgentWireEvent | null {
    if (event.type !== "tool_execution_update") {
      this.settle(event);
      return event;
    }
    const { outputDelta, callsDelta, ...update } = event;
    if (outputDelta) {
      const previous = this.texts.get(update.toolCallId);
      if (previous === undefined) return null;
      const text = previous.slice(outputDelta.start, outputDelta.end) + outputDelta.append;
      update.partialResult = { ...(update.partialResult as object), content: [{ type: "text", text }] };
    }
    if (callsDelta) {
      const previous = this.calls.get(update.toolCallId);
      if (!previous) return null;
      const calls: unknown[] = previous.calls.slice(callsDelta.start, callsDelta.start + callsDelta.length);
      for (const [index, call] of callsDelta.changed) calls[index] = call;
      update.partialResult = withCalls(update.partialResult, calls);
    }
    this.note(update);
    return update;
  }
}
