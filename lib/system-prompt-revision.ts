import { createHash } from "crypto";

/**
 * Names a state's system prompt (`systemPromptRevision`) and leaves the prompt out when it is the
 * one the page already holds. The prompt is nearly all of a state (context files, skills, tool
 * notes) and rarely changes, while the page reads the state again after every run.
 */
export function leaveOutKnownSystemPrompt(state: Record<string, unknown>, knownRevision: string | null): void {
  if (typeof state.systemPrompt !== "string") return;
  const revision = createHash("sha256").update(state.systemPrompt).digest("base64url");
  if (revision === knownRevision) delete state.systemPrompt;
  else state.systemPromptRevision = revision;
}
