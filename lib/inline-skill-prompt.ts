import remarkParse from "remark-parse";
import { unified } from "unified";
import { markdownRemarkPlugins, normalizeDisplayMath } from "./markdown";
import { INLINE_SKILL_SOURCE } from "./slash-display";

const parser = unified().use(remarkParse).use(markdownRemarkPlugins ?? []);

/** Literal tokens in the normalized Markdown, with offsets suitable for decorating the source. */
export function inlineSkillMentions(markdown: string) {
  const mentions: { name: string; start: number; end: number }[] = [];
  if (!markdown.includes("/skill:")) return mentions;
  for (const block of parser.parse(markdown).children) {
    if (block.type !== "paragraph") continue;
    for (const node of block.children) {
      const start = node.position?.start.offset;
      if (node.type !== "text" || start == null) continue;
      const raw = markdown.slice(start, node.position?.end.offset);
      for (const match of raw.matchAll(/\/skill:([\w.-]+)/gu)) {
        const from = start + match.index;
        const end = from + match[0].length;
        if ((from && !/\s/.test(markdown[from - 1])) || (end < markdown.length && !/\s/.test(markdown[end]))) continue;
        mentions.push({ name: match[1], start: from, end });
      }
    }
  }
  return mentions;
}

/** Pi loads one leading skill. Resolve it before inserting any referenced transcripts. */
export function inlineSkillPrompt(message: string, hasSkill: (name: string) => boolean): string {
  if (!message.includes("/skill:") || /^\s*[!/]/.test(message)) return message;
  const mention = inlineSkillMentions(normalizeDisplayMath(message)).find(({ name }) => hasSkill(name));
  return mention ? `/skill:${mention.name} ${INLINE_SKILL_SOURCE}${message}` : message;
}
