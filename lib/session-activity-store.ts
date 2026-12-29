// Sidebar snapshots are shared across chats. Each mounted stream owns its call ids and model.
import type { ClientAssistantMessageEvent, ToolExecutionStartWireEvent } from "./agent-events";
import { classifyTool, modelKind, type SessionActivity } from "./session-activity";
import type { AssistantMessage } from "./types";

type Kind = SessionActivity["kind"];
const activities = new Map<string, SessionActivity>();
const listeners = new Set<() => void>();
let changedDuringPoll: Set<string> | undefined;

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getActivity(id: string): SessionActivity | undefined {
  return activities.get(id);
}

function notify() {
  for (const listener of listeners) listener();
}

function replace(id: string, next: SessionActivity | undefined): boolean {
  const previous = activities.get(id);
  if (previous?.kind === next?.kind && previous?.count === next?.count) return false;
  if (next) activities.set(id, next);
  else activities.delete(id);
  return true;
}

// The catalog only applies its latest request. An event after that request started wins,
// even when it cleared a row or the response waited for a session-list reload.
export function beginActivityPoll() {
  const changedIds = new Set<string>();
  changedDuringPoll = changedIds;
  return (runningIds: readonly string[], snapshot?: Record<string, SessionActivity>) => {
    if (changedDuringPoll !== changedIds) return;
    changedDuringPoll = undefined;
    const running = new Set(runningIds);
    let changed = false;
    for (const id of activities.keys()) {
      if (running.has(id) || changedIds.has(id)) continue;
      activities.delete(id);
      changed = true;
    }
    if (snapshot) {
      for (const id of running) {
        if (changedIds.has(id)) continue;
        const next = Object.prototype.hasOwnProperty.call(snapshot, id) ? snapshot[id] : undefined;
        if (replace(id, next)) changed = true;
      }
    }
    if (changed) notify();
  };
}

function publish(id: string | null, activity: SessionActivity | undefined) {
  if (!id) return;
  changedDuringPoll?.add(id);
  if (replace(id, activity)) notify();
}

/** Only the classified kinds survive the event. The stream never needs to retain tool inputs. */
export function createStreamActivity() {
  const planned = new Map<string, Kind>();
  const running = new Map<string, Kind>();
  let model = modelKind();
  let thinking = false;

  function show(id: string | null) {
    let kind: Kind = thinking ? "thinking" : model;
    for (const tool of running.values()) kind = tool;
    publish(id, running.size > 1 ? { kind, count: running.size } : { kind });
  }

  function reset() {
    planned.clear();
    running.clear();
    thinking = false;
  }

  return {
    start(id: string | null, selected: { provider: string; modelId: string } | null) {
      reset();
      model = modelKind(selected ? { provider: selected.provider, id: selected.modelId } : undefined);
      show(id);
    },
    end(id: string | null) {
      reset();
      publish(id, undefined);
    },
    message(id: string | null, message: AssistantMessage, phase: "start" | "end") {
      if (message.model || message.provider) model = modelKind({ provider: message.provider, id: message.model });
      thinking = phase === "start" && message.content.at(-1)?.type === "thinking";
      if (phase === "end") {
        // The wire omits args from tool_execution_start. Match the normalized reply by call id.
        planned.clear();
        for (const block of message.content) {
          if (block.type === "toolCall") planned.set(block.toolCallId, classifyTool(block.toolName, block.input));
        }
      }
      show(id);
    },
    delta(id: string | null, type: ClientAssistantMessageEvent["type"]) {
      const next = type === "thinking_start" || type === "thinking_delta";
      if (thinking === next || type === "start") return;
      thinking = next;
      show(id);
    },
    toolStart(id: string | null, event: ToolExecutionStartWireEvent) {
      const { toolCallId, toolName } = event;
      running.set(toolCallId, planned.get(toolCallId) ?? classifyTool(toolName, undefined));
      show(id);
    },
    toolEnd(id: string | null, callId: string) {
      if (running.delete(callId)) show(id);
    },
  };
}
