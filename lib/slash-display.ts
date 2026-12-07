/** Identifies SDK arguments that carry the original draft with its inline mention. */
export const INLINE_SKILL_SOURCE = "<!-- pi-web:inline-skill-v1 -->\n";

/**
 * Display-only restoration for the exact envelope emitted by pi's
 * `_expandSkillCommand`. The expanded text remains the stored session input.
 */
const SKILL_EXPANSION_RE = /^<skill name="([^"\n]+)" location="([^"\n]+)">\nReferences are relative to [^\n]+\.\n\n([\s\S]*)\n<\/skill>(?:\n\n([\s\S]+))?$/;

/**
 * Restore a complete SDK skill expansion to its compact command form.
 *
 * The expression intentionally requires the opening envelope, matching
 * base-directory reference, final closing tag, and an optional two-newline args
 * suffix. This avoids collapsing ordinary text that merely starts with a
 * skill-looking tag. The greedy body capture makes the final closing tag win
 * when a skill body contains an example `</skill>` tag.
 */
export function skillExpansionToCommand(text: string): string | null {
  const skill = parseSkillExpansion(text);
  if (!skill) return null;
  if (skill.inline) return skill.args;
  return skill.args ? `/skill:${skill.name} ${skill.args}` : `/skill:${skill.name}`;
}

/** A complete SDK skill expansion read apart, as pi's TUI shows it: the
 *  skill's name, the text inside the envelope (the reference line and the
 *  skill body, what `SkillInvocationMessageComponent` expands to) and the
 *  arguments after it, which are the user's own message (empty when none). */
export interface SkillExpansion {
  name: string;
  content: string;
  args: string;
  inline?: true;
}

export function parseSkillExpansion(text: string): SkillExpansion | null {
  if (!text.startsWith("<skill ")) return null;
  const inlineBoundary = `\n</skill>\n\n${INLINE_SKILL_SOURCE}`;
  const sourceAt = text.indexOf(inlineBoundary);
  if (sourceAt >= 0) {
    const envelope = text.slice(0, sourceAt + "\n</skill>".length);
    const match = envelope.match(SKILL_EXPANSION_RE);
    if (match) return {
      name: match[1],
      content: envelope.slice(envelope.indexOf("\n") + 1, sourceAt),
      args: text.slice(sourceAt + inlineBoundary.length),
      inline: true,
    };
  }
  const match = text.match(SKILL_EXPANSION_RE);
  if (!match) return null;
  const args = match[4];
  const tail = args === undefined ? "\n</skill>".length : "\n</skill>\n\n".length + args.length;
  return {
    name: match[1],
    content: text.slice(text.indexOf("\n") + 1, text.length - tail),
    args: args ?? "",
  };
}
