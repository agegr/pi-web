import type { BlockingExtensionUiRequest, ExtensionUiRequest, WebCardOnRequest } from "./types";

/**
 * Blocking extension UI waits in arrival order, one entry per request id: the
 * dialogs (select / confirm / input / editor) in one queue, `ctx.ui.custom()`
 * panels in another. Several can be open at once — tools running in parallel,
 * each gated by a permission extension — and the server holds every one until it
 * is answered or closed, so a single slot would let a later request hide an
 * earlier one that then never gets a response.
 *
 * Every helper returns the queue it was given when nothing changes, so a
 * replayed request or a repeated close does not re-render.
 */

/**
 * A request whose answer gates the run: pi's select / confirm / input / editor,
 * or a custom overlay that has not been closed. Everything else (notify,
 * setStatus, setWidget, setTitle, …) only tells the UI something. The TUI blocks
 * on exactly these methods, so a host can tell a session parked on a person from
 * one that is only working. A command's web card placed in the right panel is
 * not one: it stays open beside the chat (a game the agent plays in turn).
 */
export function isBlockingExtensionUiRequest(
  request: ExtensionUiRequest,
): request is BlockingExtensionUiRequest {
  switch (request.method) {
    case "select":
    case "confirm":
    case "input":
    case "editor":
      return true;
    case "custom":
      return request.closed !== true && !isPanelWebCardRequest(request);
    default:
      return false;
  }
}

/** A command's web card placed in the right panel: open beside the chat, not waiting on the person. */
export function isPanelWebCardRequest(request: { webCard?: WebCardOnRequest }): boolean {
  const card = request.webCard;
  return card !== undefined && "placement" in card && card.placement === "panel";
}

/** Appends a request unless its id is already waiting (SSE reconnects replay every pending request). */
export function enqueueExtensionUiRequest<T extends { id: string }>(queue: T[], request: T): T[] {
  if (queue.some((item) => item.id === request.id)) return queue;
  return [...queue, request];
}

/**
 * Replaces the request with the same id where it stands, or appends it. A custom
 * panel re-sends its whole render under its id on every change, and that render
 * must neither move the panel in the queue nor be dropped as a replay.
 */
export function upsertExtensionUiRequest<T extends { id: string }>(queue: T[], request: T): T[] {
  const index = queue.findIndex((item) => item.id === request.id);
  if (index === -1) return [...queue, request];
  if (queue[index] === request) return queue;
  return queue.map((item, itemIndex) => itemIndex === index ? request : item);
}

/**
 * Keeps only the requests the server still holds. A close sent while this tab's
 * event stream was down never arrives, and the stale request would otherwise stay
 * at the head of the queue, hiding every request behind it.
 */
export function retainExtensionUiRequests<T extends { id: string }>(queue: T[], ids: ReadonlySet<string>): T[] {
  if (queue.every((item) => ids.has(item.id))) return queue;
  return queue.filter((item) => ids.has(item.id));
}

/** Removes exactly the request with this id: answered, cancelled, expired, or closed by Stop. */
export function removeExtensionUiRequest<T extends { id: string }>(queue: T[], id: string): T[] {
  if (!queue.some((item) => item.id === id)) return queue;
  return queue.filter((item) => item.id !== id);
}
