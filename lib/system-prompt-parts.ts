/** One stretch of the system prompt. The parts' `tag + text`, joined, are the prompt itself. */
export interface SystemPromptPart {
  /** pi's name for a section (`rules`), or a context file's path. */
  name: string;
  /** A context file inside `project_context`, rather than a section of its own. */
  file: boolean;
  /** The opening tag that names the part to the model; the preamble has none. */
  tag: string;
  text: string;
}

const BLOCK_NAME = "[a-z][a-z0-9_-]*";
/** pi's wrapper around every section but the preamble (`buildSystemPromptSections()`). */
const SECTION_OPENING = `<(${BLOCK_NAME})>`;
/** Its wrapper around each context file inside `project_context`. */
const FILE_OPENING = '<project_instructions path="(.*)">';

interface Block {
  name: string;
  start: number;
  bodyStart: number;
  bodyEnd: number;
}

/**
 * The blocks pi wrote into `text`, in order: an opening tag after a blank line, the body, and a
 * closing tag that only another such block or the end of the text follows. That last condition
 * keeps a tag a context file or a custom prompt merely quotes from ending or starting one.
 */
function findBlocks(text: string, opening: string, closingTag: (name: string) => string): Block[] {
  const next = new RegExp(`(?:^|\\n\\n)${opening}\\n`, "g");
  const follows = new RegExp(`\\n\\n${opening}\\n`, "y");
  const blocks: Block[] = [];
  for (let match = next.exec(text); match; match = next.exec(text)) {
    const bodyStart = next.lastIndex;
    const closing = `\n${closingTag(match[1])}`;
    for (let bodyEnd = text.indexOf(closing, bodyStart); bodyEnd !== -1; bodyEnd = text.indexOf(closing, bodyEnd + 1)) {
      const end = bodyEnd + closing.length;
      follows.lastIndex = end;
      if (end !== text.length && !follows.test(text)) continue;
      blocks.push({ name: match[1], start: text.indexOf("<", match.index), bodyStart, bodyEnd });
      next.lastIndex = end;
      break;
    }
  }
  return blocks;
}

/**
 * The system prompt cut where pi joined it, each context file a part of its own.
 *
 * Read from the text, not from pi's own sections: before the first run the SDK gives a host only
 * the joined prompt, and an exact prompt (Chat only, some subagents) never has sections. A text
 * without pi's tags is one part.
 */
export function splitSystemPrompt(prompt: string): SystemPromptPart[] {
  if (!prompt) return [];
  const starts: { name: string; file: boolean; start: number; tagEnd: number }[] = [];
  for (const section of findBlocks(prompt, SECTION_OPENING, (name) => `</${name}>`)) {
    starts.push({ name: section.name, file: false, start: section.start, tagEnd: section.bodyStart - 1 });
    if (section.name !== "project_context") continue;
    const body = prompt.slice(section.bodyStart, section.bodyEnd);
    for (const file of findBlocks(body, FILE_OPENING, () => "</project_instructions>")) {
      starts.push({
        name: file.name,
        file: true,
        start: section.bodyStart + file.start,
        tagEnd: section.bodyStart + file.bodyStart - 1,
      });
    }
  }
  if (starts[0]?.start !== 0) starts.unshift({ name: "preamble", file: false, start: 0, tagEnd: 0 });
  return starts.map(({ name, file, start, tagEnd }, index) => ({
    name,
    file,
    tag: prompt.slice(start, tagEnd),
    text: prompt.slice(tagEnd, starts[index + 1]?.start),
  }));
}
