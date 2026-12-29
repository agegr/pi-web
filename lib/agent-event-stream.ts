import {
  AGENT_EVENT_HEARTBEAT_MS,
  isEventIncludedInSnapshot,
  toClientAgentEvent,
} from "./agent-event-wire";
import type {
  AgentWireEvent,
  ClientMessageUpdateEvent,
  PiWebAgentEvent,
  ServerAgentEvent,
  ToolExecutionUpdateWireEvent,
} from "./agent-events";
import type { DebugEventStream } from "./debug-types";
import { errorMessage } from "./errors";
import { withoutImageData } from "./live-images";
import { ToolOutputEncoder } from "./tool-output-delta";

export interface AgentEventStreamSession {
  readonly isStreaming: boolean;
  /** The reply being streamed, which a stream opening mid-reply starts from. */
  readonly streamingMessage: Extract<ServerAgentEvent, { type: "message_start" }>["message"] | null | undefined;
  isAlive?(): boolean;
  isExtensionShutdownRequested?(): boolean;
  /**
   * The extensions' footer, header, status items and widgets as they are now, `null` or empty for
   * none. Only their changes are events, so every opening stream is told them: its page may show
   * ones from before it lost the stream, or from the wrapper this one replaced.
   */
  extensionDisplayEvents?(): ServerAgentEvent[];
  onEvent(listener: (event: ServerAgentEvent) => void): () => void;
}

/**
 * Backpressure for one SSE connection. The client is often a phone: when it
 * stops reading (screen off, backgrounded tab, flaky network) every event we
 * keep enqueueing stays in this process.
 *
 *  - above STREAM_HIGH_WATER_MARK_BYTES we drop events a later event repairs
 *    (streaming deltas, partial tool output);
 *  - above the backlog limit we terminate the stream instead, so the client
 *    reconnects and re-snapshots.
 *
 * Measured before this: a single 24 MB command with a client that stopped
 * reading left 22.7 MB queued here, and that memory only comes back with a GC
 * this app never triggers (issue #923).
 *
 * The limit also has to absorb what a healthy client on a slow link has in
 * flight: one `read` of an image emits its base64 in the tool result's
 * `message_end` (its `message_start` goes as the role only), and that queues
 * up while earlier events are still being written to the socket.
 */
const STREAM_HIGH_WATER_MARK_BYTES = 512 * 1024;
const DEFAULT_BACKLOG_LIMIT_BYTES = 16 * 1024 * 1024;
const BACKPRESSURE_LOG_INTERVAL_MS = 60_000;
let lastBackpressureLogAt = 0;

/**
 * How long `tool_execution_update` events wait to be coalesced. Each update
 * carries the tool's whole partial result, so only the latest one per tool call
 * matters: a codemode script publishes a snapshot of every call it made each
 * time one starts or ends, and bash streams its output tail per chunk. A burst
 * inside the window reaches the client as one event per tool call.
 */
export const TOOL_UPDATE_COALESCE_MS = 150;

/**
 * How long a reply's text, thinking or tool-call deltas gather before they go out as one.
 * A provider sends a delta per few tokens (a hundred or more a second on a fast model), and
 * each was its own write, `JSON.parse` and render in the page. 33 ms is two frames at 60 Hz:
 * text still moves 30 times a second, which reads as smooth, while a fast reply sends a few
 * times fewer events. The first delta after a quiet window or any other event goes at once,
 * so the first token is never held back.
 */
export const DELTA_COALESCE_MS = 33;

type DeltaEvent = ClientMessageUpdateEvent & {
  assistantMessageEvent: Extract<ClientMessageUpdateEvent["assistantMessageEvent"], { delta: string }>;
};

/** A `*_delta` the stream may join with the next one of the same block. */
function asDeltaEvent(event: AgentWireEvent): DeltaEvent | null {
  if (event.type !== "message_update") return null;
  const update = event.assistantMessageEvent;
  return (update.type === "text_delta" || update.type === "thinking_delta" || update.type === "toolcall_delta")
    && typeof update.delta === "string" && typeof update.contentIndex === "number"
    ? event as DeltaEvent
    : null;
}

/** Two deltas of one block as one: the page's reducer appends `delta`, nothing else. */
function joinDeltas(first: DeltaEvent, next: DeltaEvent): DeltaEvent | null {
  const a = first.assistantMessageEvent;
  const b = next.assistantMessageEvent;
  if (a.type !== b.type || a.contentIndex !== b.contentIndex) return null;
  return { type: "message_update", assistantMessageEvent: { ...a, ...b, delta: a.delta + b.delta } };
}

/**
 * Whether a later event repairs this one if it is dropped. A `*_delta` only
 * extends a block that its `*_end` replaces with the authoritative content, and
 * `tool_execution_update` carries the whole partial result, which the next update
 * or `tool_execution_end` supersedes, as the next `bash_output` (a command's output
 * tail) or the command's result supersedes one. `*_start` / `*_end` are never dropped: the
 * client's stream reducer creates and finalizes blocks from them.
 */
function isDroppableEvent(event: AgentWireEvent): boolean {
  if (event.type === "tool_execution_update" || event.type === "bash_output") return true;
  if (event.type !== "message_update") return false;
  const update: unknown = event.assistantMessageEvent;
  return typeof update === "object"
    && update !== null
    && typeof (update as { type?: unknown }).type === "string"
    && (update as { type: string }).type.endsWith("_delta");
}
function resolveBacklogLimitBytes(): number {
  const raw = Number(process.env.PI_WEB_SSE_BACKLOG_LIMIT_BYTES);
  return Number.isFinite(raw) && raw >= 64 * 1024 ? raw : DEFAULT_BACKLOG_LIMIT_BYTES;
}

function logBackpressure(
  sessionId: string,
  queuedBytes: number,
  limitBytes: number,
  droppedEvents: number,
  closing: boolean,
): void {
  const now = Date.now();
  if (now - lastBackpressureLogAt < BACKPRESSURE_LOG_INTERVAL_MS) return;
  lastBackpressureLogAt = now;
  const queued = `${Math.round(queuedBytes / 1024)} KB`;
  console.warn(closing
    ? `[pi-web] Agent event stream for ${sessionId} closed: client backlog ${queued} exceeds ${Math.round(limitBytes / 1024)} KB; it reconnects and re-snapshots.`
    : `[pi-web] Agent event stream for ${sessionId} is behind (${queued} queued): dropping rebuildable deltas (${droppedEvents} so far).`);
}

/**
 * Registry of live SSE streams, closed from the SIGINT/SIGTERM hook in
 * instrumentation.ts.
 *
 * In production Next 16 handles those signals with `server.close()` and waits
 * for every connection to end, with no timeout and no `closeAllConnections`
 * (that call is dev-only in next/dist/server/lib/start-server.js). An SSE
 * stream only ends when the client disconnects, so without this the process
 * stops listening (502 upstream) but never exits.
 *
 * instrumentation.ts and the route handlers are bundled into separate module
 * graphs, each with its own copy of this module; a plain module-level Set
 * would be two disconnected registries. Symbol.for + globalThis shares one.
 */
const CLOSER_REGISTRY: symbol = Symbol.for("pi-web.agentEventStreamClosers");
type StreamCloser = (closeController: boolean | "error") => void;
const activeStreamClosers: Set<StreamCloser> =
  ((globalThis as Record<symbol, Set<StreamCloser>>)[CLOSER_REGISTRY] ??= new Set<StreamCloser>());

/**
 * What the debug panel lists of each live stream, keyed by its closer. A registry of its own:
 * older module copies share the closer Set's shape, and a stream opened before a hot reload of
 * this file is counted there but not listed here.
 */
const STREAM_INFO_REGISTRY: symbol = Symbol.for("pi-web.agentEventStreamInfos");
interface AgentEventStreamInfo {
  sessionId: string;
  holder: string | null;
  address: string | null;
  client: string | null;
  openedAt: number;
  connectedAt: number | null;
  lastWriteAt: number | null;
  droppedEvents(): number;
  queuedBytes(): number;
}
const streamInfos: Map<StreamCloser, AgentEventStreamInfo> =
  ((globalThis as Record<symbol, Map<StreamCloser, AgentEventStreamInfo>>)[STREAM_INFO_REGISTRY] ??= new Map());

/** Close every live SSE stream (called on process shutdown signals). */
export function closeAllAgentEventStreams(): void {
  for (const close of [...activeStreamClosers]) {
    try { close("error"); } catch { /* stream already closed */ }
  }
}

/** The live streams, for the debug panel: times and counts, never the request or a payload. */
export function listAgentEventStreams(): (DebugEventStream & { sessionId: string })[] {
  const listed: (DebugEventStream & { sessionId: string })[] = [];
  for (const info of streamInfos.values()) {
    try {
      listed.push({
        sessionId: info.sessionId,
        holder: info.holder,
        address: info.address,
        client: info.client,
        openedAt: info.openedAt,
        connectedAt: info.connectedAt,
        lastWriteAt: info.lastWriteAt,
        droppedEvents: info.droppedEvents(),
        queuedBytes: info.queuedBytes(),
      });
    } catch {
      // An entry another version of this file left behind.
    }
  }
  return listed;
}

/** Every live agent event stream, those opened before a hot reload of this file included. */
export function countAgentEventStreams(): number {
  return activeStreamClosers.size;
}

/**
 * Open the SSE transport immediately, then publish the session snapshot only
 * after the agent is ready and its event listener has been installed.
 * `meta` (the page's id, the request's reported address and browser label) only labels the
 * stream for the debug panel. `outputDeltas`: the page puts a running tool's output together from
 * its changes (lib/tool-output-delta.ts); without it every update carries the whole output.
 * `deferImages`: it loads a message's images by URL (lib/live-images.ts).
 */
export function createAgentEventStream(
  req: Request,
  sessionId: string,
  sessionPromise: Promise<AgentEventStreamSession>,
  meta?: { holder?: string | null; address?: string | null; client?: string | null },
  { outputDeltas = false, deferImages = false }: { outputDeltas?: boolean; deferImages?: boolean } = {},
): ReadableStream<Uint8Array> {
  let cancelStream: (closeController: boolean | "error") => void = () => {};

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => void) | null = null;
      let abortHandler: (() => void) | null = null;
      // Latest `tool_execution_update` per tool call id, waiting for the flush.
      const pendingToolUpdates = new Map<string, ToolExecutionUpdateWireEvent>();
      let toolUpdateTimer: ReturnType<typeof setTimeout> | null = null;
      const toolOutputs = outputDeltas ? new ToolOutputEncoder() : null;
      // Deltas gathered while the window since the last one sent is open (DELTA_COALESCE_MS).
      let pendingDelta: DeltaEvent | null = null;
      let deltaTimer: ReturnType<typeof setTimeout> | null = null;

      // "error": hard-terminate the response (SSE client sees a broken
      // stream and reconnects). Used on process shutdown: a plain close() is
      // swallowed by the Next/Node response pipeline without emitting a
      // chunked termination, so the socket stays ESTABLISHED and Next's
      // server.close() drain never completes (the original zombie bug).
      // Also used when a client stops consuming: a graceful close() there
      // would leave the socket (and the queued backlog) alive.
      // "true": graceful close after we finished writing a final event.
      const cleanup = (closeController: boolean | "error", reason?: Error) => {
        if (closed) return;
        // A graceful end still delivers the deltas gathered for it.
        if (closeController === true) flushDelta();
        closed = true;
        activeStreamClosers.delete(cleanup);
        streamInfos.delete(cleanup);
        if (heartbeat !== null) clearInterval(heartbeat);
        if (toolUpdateTimer !== null) clearTimeout(toolUpdateTimer);
        if (deltaTimer !== null) clearTimeout(deltaTimer);
        pendingToolUpdates.clear();
        pendingDelta = null;
        unsubscribe?.();
        unsubscribe = null;
        if (abortHandler) req.signal.removeEventListener("abort", abortHandler);
        if (closeController === "error") {
          try { controller.error(reason ?? new Error("pi-web server shutting down")); } catch { /* already closed */ }
        } else if (closeController) {
          try { controller.close(); } catch { /* stream already closed */ }
        }
      };
      cancelStream = cleanup;
      activeStreamClosers.add(cleanup);

      const backlogLimitBytes = resolveBacklogLimitBytes();
      let droppedEvents = 0;
      const info: AgentEventStreamInfo = {
        sessionId,
        holder: meta?.holder ?? null,
        address: meta?.address ?? null,
        client: meta?.client ?? null,
        openedAt: Date.now(),
        connectedAt: null,
        lastWriteAt: null,
        droppedEvents: () => droppedEvents,
        queuedBytes: () => Math.max(0, STREAM_HIGH_WATER_MARK_BYTES - (controller.desiredSize ?? STREAM_HIGH_WATER_MARK_BYTES)),
      };
      streamInfos.set(cleanup, info);
      /** Whether the text is on its way: false when it was dropped or the stream is over. */
      const enqueueText = (text: string, options?: { droppable?: boolean }): boolean => {
        if (closed) return false;
        const desiredSize = controller.desiredSize;
        if (desiredSize === null) {
          cleanup(false);
          return false;
        }
        const queuedBytes = STREAM_HIGH_WATER_MARK_BYTES - desiredSize;
        if (options?.droppable && queuedBytes > STREAM_HIGH_WATER_MARK_BYTES) {
          droppedEvents += 1;
          logBackpressure(sessionId, queuedBytes, backlogLimitBytes, droppedEvents, false);
          return false;
        }
        if (queuedBytes > backlogLimitBytes) {
          logBackpressure(sessionId, queuedBytes, backlogLimitBytes, droppedEvents, true);
          cleanup(
            "error",
            new Error(`pi-web agent event stream closed: client backlog exceeded ${Math.round(backlogLimitBytes / 1024)} KB`),
          );
          return false;
        }
        try {
          controller.enqueue(encoder.encode(text));
          info.lastWriteAt = Date.now();
          return true;
        } catch {
          cleanup(false);
          return false;
        }
      };
      const enqueueEvent = (data: AgentWireEvent, options?: { droppable?: boolean }) => (
        enqueueText(`data: ${JSON.stringify(data)}\n\n`, options)
      );
      const flushDelta = () => {
        if (pendingDelta === null) return;
        const delta = pendingDelta;
        pendingDelta = null;
        enqueueEvent(delta, { droppable: true });
      };
      // The window ends with what gathered in it; a window that gathered nothing lets the next
      // delta go at once.
      const endDeltaWindow = () => {
        deltaTimer = null;
        if (pendingDelta === null) return;
        flushDelta();
        deltaTimer = setTimeout(endDeltaWindow, DELTA_COALESCE_MS);
      };
      const sendDelta = (delta: DeltaEvent) => {
        if (deltaTimer === null) {
          enqueueEvent(delta, { droppable: true });
          deltaTimer = setTimeout(endDeltaWindow, DELTA_COALESCE_MS);
          return;
        }
        const joined = pendingDelta && joinDeltas(pendingDelta, delta);
        if (joined) {
          pendingDelta = joined;
          return;
        }
        flushDelta();
        pendingDelta = delta;
      };
      // Everything the stream carries goes through here, as the `AgentWireEvent` the page parses.
      // Gathered deltas go first, so no event overtakes them, and the next delta starts a window.
      const encode = (data: AgentWireEvent, options?: { droppable?: boolean }) => {
        flushDelta();
        if (deltaTimer !== null) {
          clearTimeout(deltaTimer);
          deltaTimer = null;
        }
        return enqueueEvent(data, options);
      };
      // The events this stream writes itself. The session's own are relayed through
      // toClientAgentEvent() (`forwardEvent`).
      const write = (event: PiWebAgentEvent, options?: { droppable?: boolean }) => encode(event, options);
      const flushToolUpdates = () => {
        toolUpdateTimer = null;
        const updates = [...pendingToolUpdates.values()];
        pendingToolUpdates.clear();
        for (const update of updates) {
          if (encode(toolOutputs?.encode(update) ?? update, { droppable: true })) toolOutputs?.note(update);
        }
      };
      const sendClientEvent = (clientEvent: AgentWireEvent) => {
        if (clientEvent.type === "tool_execution_update") {
          pendingToolUpdates.set(clientEvent.toolCallId, clientEvent);
          toolUpdateTimer ??= setTimeout(flushToolUpdates, TOOL_UPDATE_COALESCE_MS);
          return;
        }
        // The end supersedes a partial result still waiting here, and the client
        // would treat one arriving after the end as a tool that is running again.
        // agent_end does the same for any tool call whose end never came.
        if (clientEvent.type === "tool_execution_end") {
          pendingToolUpdates.delete(clientEvent.toolCallId);
        } else if (clientEvent.type === "agent_end") {
          pendingToolUpdates.clear();
        }
        toolOutputs?.settle(clientEvent);
        const delta = asDeltaEvent(clientEvent);
        if (delta) sendDelta(delta);
        else encode(clientEvent, { droppable: isDroppableEvent(clientEvent) });
      };
      const forwardEvent = (event: ServerAgentEvent, snapshot: unknown) => {
        if (isEventIncludedInSnapshot(event, snapshot)) return;
        const clientEvent = toClientAgentEvent(event);
        if (deferImages && clientEvent?.type === "message_end") {
          sendClientEvent({ ...clientEvent, message: withoutImageData(clientEvent.message) });
        } else if (clientEvent) sendClientEvent(clientEvent);
      };

      const publishSession = async () => {
        try {
          const session = await sessionPromise;
          if (closed) return;
          if (session.isAlive && !session.isAlive() && !session.isExtensionShutdownRequested?.()) {
            cleanup(true);
            return;
          }

          const bufferedEvents: ServerAgentEvent[] = [];
          let snapshotPublished = false;
          const handleEvent = (event: ServerAgentEvent) => {
            if (event.type === "session_ended") {
              encode(event);
              cleanup(true);
              return;
            }
            if (event.type === "session_shutdown") {
              cleanup(true);
              return;
            }
            if (!snapshotPublished) {
              bufferedEvents.push(event);
              return;
            }
            forwardEvent(event, snapshot);
          };

          const stopListening = session.onEvent(handleEvent);
          if (closed) {
            stopListening();
            return;
          }
          if (session.isAlive && !session.isAlive() && !session.isExtensionShutdownRequested?.()) {
            stopListening();
            cleanup(true);
            return;
          }
          unsubscribe = stopListening;

          const snapshot = session.streamingMessage;
          write({
            type: "connected",
            sessionId,
            isStreaming: session.isStreaming,
            // onEvent() has just replayed every request the session still holds,
            // so a reconnecting client can drop the ones closed while it was away.
            pendingExtensionUiIds: bufferedEvents.flatMap((event) => (
              event.type === "extension_ui_request" && typeof event.id === "string" ? [event.id] : []
            )),
          });
          info.connectedAt = Date.now();
          for (const event of session.extensionDisplayEvents?.() ?? []) forwardEvent(event, snapshot);
          for (const event of bufferedEvents) forwardEvent(event, snapshot);
          if (snapshot !== undefined && snapshot !== null) {
            forwardEvent({ type: "message_start", message: snapshot }, undefined);
          }
          snapshotPublished = true;
        } catch (error) {
          if (closed) return;
          write({
            type: "startup_error",
            errorMessage: `Failed to start agent: ${errorMessage(error)}`,
          });
          cleanup(true);
        }
      };

      // Attach the rejection handler before checking the request signal. The
      // route may already have started a shared cold-start promise.
      void publishSession();

      abortHandler = () => cleanup(true);
      if (req.signal.aborted) {
        cleanup(true);
        return;
      }
      req.signal.addEventListener("abort", abortHandler, { once: true });

      heartbeat = setInterval(() => write({ type: "heartbeat" }, { droppable: true }), AGENT_EVENT_HEARTBEAT_MS);

      // Force the response headers through without claiming that the agent is
      // ready. The client waits for the later `connected` data event.
      enqueueText(":\n\n");
    },
    cancel() {
      cancelStream(false);
    },
  }, {
    highWaterMark: STREAM_HIGH_WATER_MARK_BYTES,
    size: (chunk) => chunk.byteLength,
  });
}
