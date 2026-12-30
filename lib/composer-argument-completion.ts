import { replaceTextareaRange } from "@/lib/composer-textarea";

// A slash command's argument completion in the composer: which text a request
// completes, whether its answer is still current, and how a pick replaces it.

export interface ArgumentCompletionTarget {
  commandName: string;
  prefix: string;
  start: number;
  end: number;
}

export function argumentCompletionSnapshotKey(value: string, start: number, end: number, draftKey: string | undefined): string {
  return JSON.stringify([value, start, end, draftKey]);
}

export function argumentCompletionSnapshotIsCurrent(storedSnapshot: string | null, currentSnapshot: string | null): boolean {
  return storedSnapshot !== null && storedSnapshot === currentSnapshot;
}

export function argumentCompletionIsSuppressed(snapshot: string, suppressedSnapshot: string | null): boolean {
  return snapshot === suppressedSnapshot;
}

export function ownsArgumentCompletionRequest(
  requestId: number,
  currentRequestId: number,
  controller: AbortController,
  currentController: AbortController | null,
): boolean {
  return requestId === currentRequestId && controller === currentController;
}

export function argumentCompletionOwnsEscape(input: {
  visibleResults: boolean;
  pendingRequest: boolean;
  snapshot: string | null;
  suppressedSnapshot: string | null;
}): boolean {
  return input.visibleResults || (input.pendingRequest && input.snapshot !== null && input.suppressedSnapshot !== input.snapshot);
}

export function getArgumentCompletionTarget(value: string, caret: number): ArgumentCompletionTarget | null {
  const beforeCaret = value.slice(0, caret);
  // pi's TUI completes a slash command on its own line, and pi runs only a prompt that starts with one.
  if (/[\r\n]/.test(beforeCaret)) return null;
  const leadingTrim = beforeCaret.length - beforeCaret.trimStart().length;
  const commandText = beforeCaret.trimStart();
  if (!commandText.startsWith("/")) return null;
  const separator = commandText.indexOf(" ");
  if (separator <= 0) return null;
  return {
    commandName: commandText.slice(1, separator),
    prefix: commandText.slice(separator + 1),
    start: leadingTrim + separator + 1,
    end: caret,
  };
}

export function replaceArgumentCompletion(
  textarea: HTMLTextAreaElement,
  target: ArgumentCompletionTarget,
  value: string,
  draftKey: string | undefined,
  afterNativeInput: (snapshot: string) => void,
): string {
  replaceTextareaRange(textarea, target.start, target.end, value);
  const snapshot = argumentCompletionSnapshotKey(textarea.value, textarea.selectionStart, textarea.selectionEnd, draftKey);
  afterNativeInput(snapshot);
  return snapshot;
}

// Plain replacement for when execCommand is unavailable or refuses: no undo
// entry, but the mention still lands and React's onChange still fires.
