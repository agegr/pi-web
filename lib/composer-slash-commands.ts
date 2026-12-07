import type { MessageKey, Translate } from "@/lib/i18n/types";
import type { SlashCommandInfo } from "@/hooks/useAgentSession";
import { isBareMcpCommand, isBuiltinMcpCommand } from "@/lib/mcp-command";

// The composer's slash commands: pi-web's built-ins and when they run, and the
// palette's filtering, grouping and ordering of every command it offers.

export const TEXT_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export type BuiltinSlashCommand = {
  name: string;
  /** Its description's message key. */
  description: MessageKey;
  source: "builtin";
  availableWhileStreaming?: boolean;
};

export type SlashCommandPaletteItem = SlashCommandInfo | BuiltinSlashCommand;

export type SlashCommandSource = SlashCommandPaletteItem["source"];

export const BUILTIN_SLASH_COMMANDS: BuiltinSlashCommand[] = [
  { name: "compact", description: "chat.commandCompact", source: "builtin" },
  { name: "auto-compact", description: "chat.commandAutoCompact", source: "builtin" },
  { name: "reload", description: "chat.commandReload", source: "builtin" },
  { name: "name", description: "chat.commandName", source: "builtin" },
  { name: "session", description: "chat.commandSession", source: "builtin", availableWhileStreaming: true },
  { name: "copy", description: "chat.commandCopy", source: "builtin", availableWhileStreaming: true },
  { name: "clone", description: "chat.commandClone", source: "builtin" },
  // A side chat forks the session while it runs (ADR 0007): the primary use
  // case is a side question during a long parent run, so it must be offered
  // mid-stream. The fork is file-level, never touching the running agent.
  { name: "side", description: "chat.commandSide", source: "builtin", availableWhileStreaming: true },
];

/** The `/` token at the caret. `query` is the text after `/` up to the caret, not lowercased. */
export interface SlashToken {
  query: string;
  /** Index of `/`. */
  start: number;
  /** Caret. The replaced range ends here, before one trailing space is swallowed. */
  end: number;
}

function clampCaret(text: string, caret: number): number {
  if (!Number.isFinite(caret)) return text.length;
  return Math.max(0, Math.min(text.length, Math.floor(caret)));
}

/** A second `/` or `\\` anywhere in the caret's word is a path, even when it sits past the caret. */
function isSlashPathWord(text: string, wordStart: number, caret: number): boolean {
  let wordEnd = caret;
  while (wordEnd < text.length && !/\s/.test(text[wordEnd] ?? "")) wordEnd += 1;
  return /[/\\]/.test(text.slice(wordStart + 1, wordEnd));
}

/**
 * The slash command being typed at the caret, or null when the caret's word is not one.
 * The `/` starts the whitespace-delimited word. A path (`/src/a.ts`, `/src\\a`) is not a command.
 */
export function extractSlashToken(text: string, caret: number): SlashToken | null {
  const cursor = clampCaret(text, caret);
  let tokenStart = cursor;
  while (tokenStart > 0 && !/\s/.test(text[tokenStart - 1] ?? "")) tokenStart -= 1;
  if (text[tokenStart] !== "/") return null;
  // selectionStart at the slash is the caret before it. The command starts once the caret passes it.
  if (cursor === tokenStart) return null;
  if (isSlashPathWord(text, tokenStart, cursor)) return null;
  return { query: text.slice(tokenStart + 1, cursor), start: tokenStart, end: cursor };
}

export function completeSlashToken(
  text: string,
  token: SlashToken,
  name: string,
): { text: string; caret: number } {
  const replacement = `/${name} `;
  const end = text[token.end] === " " ? token.end + 1 : token.end;
  return {
    text: text.slice(0, token.start) + replacement + text.slice(end),
    caret: token.start + replacement.length,
  };
}

export function getBuiltinSlashCommand(message: string): BuiltinSlashCommand | undefined {
  const match = message.trim().match(/^\/([^\s]+)(?:\s|$)/);
  if (!match) return undefined;
  return BUILTIN_SLASH_COMMANDS.find((command) => command.name === match[1]);
}

export function canRunBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return getBuiltinSlashCommand(message)?.availableWhileStreaming === true;
}

/**
 * Whether a message sent while a run streams goes to the built-in handler
 * first: a built-in that may run then, or a bare `/mcp`, which opens
 * Settings › MCP when pi's built-in MCP extension owns it (useAgentSession)
 * and is otherwise sent as before.
 */
export function offersBuiltinSlashCommandWhileStreaming(message: string): boolean {
  return canRunBuiltinSlashCommandWhileStreaming(message) || isBareMcpCommand(message);
}

export function isExactSlashCommand(message: string, command: SlashCommandPaletteItem): boolean {
  return command.source === "builtin" && message.trim() === `/${command.name}`;
}

/**
 * Whether Enter on the highlighted palette entry submits the message rather
 * than completing it to "/name ": a built-in typed in full (while a run
 * streams, only one that may run then), or a bare `/mcp` on pi's built-in
 * `/mcp`, which opens Settings › MCP at once, as it does before the command
 * list has loaded. Every other extension command still takes a second Enter.
 */
export function submitsSlashCommandOnEnter(message: string, command: SlashCommandPaletteItem, isStreaming: boolean): boolean {
  if (command.source === "builtin") {
    return isExactSlashCommand(message, command) && (!isStreaming || command.availableWhileStreaming === true);
  }
  return isBuiltinMcpCommand(command) && isBareMcpCommand(message);
}

export const SLASH_SOURCES: SlashCommandSource[] = ["builtin", "extension", "prompt", "skill"];

export const SLASH_SOURCE_GROUP_LABEL_KEYS: Record<SlashCommandSource, MessageKey> = {
  builtin: "chat.builtIn",
  extension: "chat.extensions",
  prompt: "chat.prompts",
  skill: "chat.skills",
};

export const SLASH_SOURCE_ORDER: Record<SlashCommandSource, number> = {
  builtin: 0,
  extension: 1,
  prompt: 2,
  skill: 3,
};

// pi's TUI matches a skill by its bare name (pi-tui's
// CombinedAutocompleteProvider), so `/copy` finds `skill:copy-text` by prefix;
// the full `skill:<name>` still matches a query that spells the prefix.
export function slashMatchRank(command: SlashCommandPaletteItem, query: string): number {
  const name = command.name.toLowerCase();
  const bareName = command.source === "skill" && name.startsWith("skill:") ? name.slice("skill:".length) : name;
  if (bareName === query || name === query) return 0;
  if (bareName.startsWith(query) || name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  return 3;
}

export function getSlashDescription(command: SlashCommandPaletteItem, t: Translate): string {
  return command.source === "builtin" ? t(command.description) : command.description ?? "";
}

/**
 * The palette's matches for a lower-cased query. pi's TUI matches names only;
 * the palette searches descriptions too, but only when no name matches, so
 * `/copy` lists the built-in, not every skill whose description says "copy".
 */
export function filterSlashCommands(
  commands: SlashCommandPaletteItem[],
  query: string,
  t: Translate,
): SlashCommandPaletteItem[] {
  const ranked = commands.map((command) => ({ command, rank: slashMatchRank(command, query) }));
  const byName = ranked.filter(({ rank }) => rank < 3);
  const matches = byName.length > 0
    ? byName
    : ranked.filter(({ command }) => getSlashDescription(command, t).toLowerCase().includes(query));
  return matches
    .sort((a, b) => a.rank - b.rank
      || SLASH_SOURCE_ORDER[a.command.source] - SLASH_SOURCE_ORDER[b.command.source]
      || TEXT_COLLATOR.compare(a.command.name, b.command.name))
    .map(({ command }) => command);
}

// Skill slash commands are named "skill:<skillName>"; look the skill up in the
// dormancy map fetched from /api/skills. Unknown skills are treated as active.
export function isDormantSkillCommand(command: SlashCommandPaletteItem, dormancy: Record<string, boolean>): boolean {
  if (command.source !== "skill" || !command.name.startsWith("skill:")) return false;
  return dormancy[command.name.slice("skill:".length)] === true;
}

export function buildSlashCommandLayout(
  commands: SlashCommandPaletteItem[],
  dormancy: Record<string, boolean>,
  query = "",
) {
  let index = 0;
  const groups = SLASH_SOURCES
    .map((source) => {
      const sourceCommands = commands.filter((command) => command.source === source);
      const orderedCommands = source === "skill" && !query
        ? [
            ...sourceCommands.filter((command) => !isDormantSkillCommand(command, dormancy)),
            ...sourceCommands.filter((command) => isDormantSkillCommand(command, dormancy)),
          ]
        : sourceCommands;
      return {
        source,
        items: orderedCommands.map((command) => ({ command, index: index++ })),
      };
    })
    .filter((group) => group.items.length > 0);

  return {
    commands: groups.flatMap((group) => group.items.map(({ command }) => command)),
    groups,
  };
}
