import type { BuiltinSlashCommandResult } from "@/hooks/useAgentSession";
import type { AttachedImage } from "./composer-images";
import { canRunBuiltinSlashCommandWhileStreaming, offersBuiltinSlashCommandWhileStreaming } from "./composer-slash-commands";
import { isBareMcpCommand } from "./mcp-command";
import { withSessionReferences, type SessionReferenceTarget } from "./session-reference-target";

// What the composer does with its draft when it is sent: a built-in slash command runs with the
// composer locked, a message goes to the agent, and while a run streams it is steered or queued
// as a follow-up. ChatInput binds its state, refs and props into these and calls them.

interface Ref<T> {
  current: T;
}

export function canClearBuiltinCommandInput(message: string, imageCount: number, submittedMessage: string): boolean {
  return imageCount === 0 && message.trim() === submittedMessage;
}

export interface BuiltinCommandComposer {
  attachedImageCount: number;
  onBuiltinCommand?: (message: string) => Promise<BuiltinSlashCommandResult>;
  builtinCommandPendingRef: Ref<boolean>;
  setBuiltinCommandPending: (pending: boolean) => void;
  /** The textarea to focus again once the lock lifts (builtinCommandFocusEffect). */
  builtinCommandFocusRef: Ref<HTMLTextAreaElement | null>;
  textareaRef: { readonly current: HTMLTextAreaElement | null };
  draftKeyRef: { readonly current: string | null | undefined };
  valueRef: { readonly current: string };
  attachedImagesRef: { readonly current: readonly unknown[] };
  clearInput: () => void;
  /** lib/draft-store's holdStoredDraft. */
  holdStoredDraft: (key: string) => () => void;
}

/**
 * Runs `msg` as a built-in slash command, the composer locked until it settles. False when it is
 * not one (images attached, no slash, no handler, or the handler passed it on); true while
 * another one still runs.
 */
export async function runLockedBuiltinCommand(msg: string, composer: BuiltinCommandComposer): Promise<boolean> {
  const {
    attachedImageCount, onBuiltinCommand, builtinCommandPendingRef, setBuiltinCommandPending, builtinCommandFocusRef,
    textareaRef, draftKeyRef, valueRef, attachedImagesRef, clearInput, holdStoredDraft,
  } = composer;
  if (attachedImageCount || !msg.startsWith("/") || !onBuiltinCommand) return false;
  if (builtinCommandPendingRef.current) return true;
  builtinCommandFocusRef.current = document.activeElement === textareaRef.current ? textareaRef.current : null;
  builtinCommandPendingRef.current = true;
  setBuiltinCommandPending(true);
  // The command stays in the composer while it runs, but it was already
  // issued: a reload meanwhile must not bring it back to be run again.
  const releaseStoredDraft = draftKeyRef.current ? holdStoredDraft(draftKeyRef.current) : null;
  try {
    const result = await onBuiltinCommand(msg);
    if (!result.handled) return false;
    if (!result.error && canClearBuiltinCommandInput(valueRef.current, attachedImagesRef.current.length, msg)) clearInput();
    return true;
  } finally {
    releaseStoredDraft?.();
    builtinCommandPendingRef.current = false;
    setBuiltinCommandPending(false);
  }
}

/**
 * The layout effect on the built-in command lock. While it holds, a pointer press elsewhere
 * cancels the focus return; once it lifts, the textarea that had focus gets it back.
 */
export function builtinCommandFocusEffect(
  builtinCommandPending: boolean,
  builtinCommandFocusRef: Ref<HTMLTextAreaElement | null>,
): (() => void) | undefined {
  if (builtinCommandPending) {
    const cancelRestore = (event: PointerEvent) => {
      if (event.target !== builtinCommandFocusRef.current) builtinCommandFocusRef.current = null;
    };
    document.addEventListener("pointerdown", cancelRestore, true);
    return () => document.removeEventListener("pointerdown", cancelRestore, true);
  }
  const textarea = builtinCommandFocusRef.current;
  builtinCommandFocusRef.current = null;
  // Disabling the fieldset blurs its editor. Wait for the enabling commit,
  // and leave focus alone if the command or the user moved it elsewhere.
  if (textarea?.isConnected && document.activeElement === document.body
    && !document.querySelector('[aria-modal="true"]')) {
    textarea.focus({ preventScroll: true });
  }
}

interface ComposerDraft {
  value: string;
  attachedImages: AttachedImage[];
  attachedReferencesRef: { readonly current: readonly SessionReferenceTarget[] };
  onAudioUnlock?: () => void;
  runBuiltinCommand: (message: string) => Promise<boolean>;
  clearInput: () => void;
}

export interface SendComposer extends ComposerDraft {
  isStreaming: boolean;
  onSend: (message: string, images?: AttachedImage[]) => void;
}

/** The send button and the send key: a built-in command, a `!` command beside a run, or a message. */
export async function sendDraft(composer: SendComposer): Promise<void> {
  const { value, attachedReferencesRef, attachedImages, onAudioUnlock, isStreaming, runBuiltinCommand, clearInput, onSend } = composer;
  const msg = value.trim();
  const references = attachedReferencesRef.current;
  if (!msg && !attachedImages.length && !references.length) return;
  onAudioUnlock?.();
  const builtinAllowed = !isStreaming || offersBuiltinSlashCommandWhileStreaming(msg);
  if (builtinAllowed && await runBuiltinCommand(msg)) return;
  // A `!` command runs beside the run, as in pi's TUI; anything else queues.
  if (isStreaming && !(msg.startsWith("!") && !attachedImages.length)) return;
  clearInput();
  // The chips become `[title](#session:id)` tokens at the end of the message,
  // the one form the server expands (lib/session-reference.ts).
  onSend(withSessionReferences(msg, references), attachedImages.length ? attachedImages : undefined);
}

export interface QueueComposer extends ComposerDraft {
  /** An extension asked something the person has not answered yet. */
  awaitsAnswer: boolean;
  onBuiltinCommand?: (message: string) => Promise<BuiltinSlashCommandResult>;
  onPromptWithStreamingBehavior?: (message: string, behavior: "steer" | "followUp", images?: AttachedImage[]) => void;
  onSteer?: (message: string, images?: AttachedImage[]) => void;
  onFollowUp?: (message: string, images?: AttachedImage[]) => void;
  /** sendDraft, bound: a shell command is sent, never steered. */
  handleSend: () => Promise<void>;
}

/** Steers the draft into the running agent or queues it as a follow-up. */
export function queueDraft(mode: "steer" | "followup", composer: QueueComposer): void {
  const {
    value, attachedReferencesRef, attachedImages, handleSend, onAudioUnlock, onPromptWithStreamingBehavior, clearInput,
    onSteer, onFollowUp, onBuiltinCommand, runBuiltinCommand, awaitsAnswer,
  } = composer;
  const text = value.trim();
  // A steer or follow-up carries the chips too: clearInput() drops them.
  const msg = withSessionReferences(text, attachedReferencesRef.current);
  if (!msg && !attachedImages.length) return;
  if (text.startsWith("!") && !attachedImages.length) {
    // A shell command is never steered into the run as text.
    void handleSend();
    return;
  }
  onAudioUnlock?.();
  const images = attachedImages.length ? attachedImages : undefined;
  const queue = () => {
    // pi's TUI puts the question in the editor's place, so the agent never gets a message typed
    // beside it, least of all one meant as its answer: the draft stays until it is answered.
    if (awaitsAnswer) return;
    const streamingBehavior = mode === "steer" ? "steer" : "followUp";
    if (msg.startsWith("/") && onPromptWithStreamingBehavior) {
      clearInput();
      onPromptWithStreamingBehavior(msg, streamingBehavior, images);
      return;
    }
    clearInput();
    if (mode === "steer" && onSteer) {
      onSteer(msg, images);
    } else if (mode === "followup" && onFollowUp) {
      onFollowUp(msg, images);
    }
  };
  if (!attachedImages.length && onBuiltinCommand && canRunBuiltinSlashCommandWhileStreaming(msg)) {
    void runBuiltinCommand(msg);
    return;
  }
  if (!attachedImages.length && onBuiltinCommand && isBareMcpCommand(msg)) {
    // Settings › MCP opens when pi's built-in MCP extension owns /mcp; another
    // extension's /mcp is queued as before. The composer is disabled meanwhile.
    void runBuiltinCommand(msg).then((handled) => {
      if (!handled) queue();
    }, () => queue());
    return;
  }
  queue();
}
