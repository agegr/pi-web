// A provider's settings entry (ADR 0008): an extension that registered a provider can
// declare one button for the provider's detail pane in Settings › Models. Clicking it
// runs an extension command in the session, so the extension owns the UI (its command's
// web card or TUI panel) and Pi Web only draws the entry.

/** The bus message an extension emits to declare its provider's settings entry. */
export const WEB_PROVIDER_ACTION_CHANNEL = "pi-web/v1/provider-action";

export interface ProviderAction {
  /** The provider id `pi.registerProvider()` registered. */
  provider: string;
  /** The button's text; the extension's own i18n. */
  label: string;
  /** The extension command line, without its leading `/` (a leading `/` is accepted). */
  command: string;
}

/** The part of pi's EventBus the runtime reads (an extension's `pi.events`). */
export type ProviderActionEventBus = {
  on(channel: string, handler: (data: unknown) => void): () => void;
};

const PROVIDER_MAX_LENGTH = 128;
const LABEL_MAX_LENGTH = 64;
const COMMAND_MAX_LENGTH = 1024;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function cleanText(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength || CONTROL_CHARACTERS.test(trimmed)) return null;
  return trimmed;
}

/** `pi-web/v1/provider-action` `{ provider, label, command }`, read strictly. */
export function parseProviderActionMessage(data: unknown): ProviderAction | null {
  if (!data || typeof data !== "object") return null;
  const { provider, label, command } = data as { provider?: unknown; label?: unknown; command?: unknown };
  const id = cleanText(provider, PROVIDER_MAX_LENGTH);
  const text = cleanText(label, LABEL_MAX_LENGTH);
  const line = cleanText(command, COMMAND_MAX_LENGTH + 1);
  if (!id || !text || !line) return null;
  const commandLine = cleanText(line.replace(/^\/+/, ""), COMMAND_MAX_LENGTH);
  if (!commandLine) return null;
  return { provider: id, label: text, command: commandLine };
}

/**
 * The provider actions registered on one extension load's bus, last registration for a
 * provider wins (a reload sends the same one again, as a tool card's).
 */
export function collectProviderActions(bus: ProviderActionEventBus): Map<string, ProviderAction> {
  const actions = new Map<string, ProviderAction>();
  bus.on(WEB_PROVIDER_ACTION_CHANNEL, (data) => {
    const action = parseProviderActionMessage(data);
    if (action) actions.set(action.provider, action);
  });
  return actions;
}

/** The prompt text that runs the action's extension command. */
export function providerActionPrompt(action: Pick<ProviderAction, "command">): string {
  return `/${action.command}`;
}

/** The command's invocation name, the first word of the command line. */
export function providerActionCommandName(action: Pick<ProviderAction, "command">): string {
  return action.command.split(/\s+/, 1)[0] ?? "";
}
