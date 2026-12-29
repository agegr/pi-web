import {
  COLLECTION_STYLE_BLOCK,
  EVENT_MAPPING,
  EVENT_POP,
  EVENT_SCALAR,
  EVENT_SEQUENCE,
  SCALAR_STYLE_PLAIN,
  dump as stringifyYaml,
  getScalarValue,
  parseEvents,
} from "js-yaml";
import { isDeepStrictEqual } from "util";
import { parseFrontmatter } from "./frontmatter";

type Frontmatter = Record<string, unknown>;

interface RootEntry {
  key: string;
  /** Where the key's first line starts. */
  start: number;
  /** Where a plain value ends: only a comment can follow on its line. */
  plainEnd?: number;
}

function toYaml(data: Frontmatter): string {
  return stringifyYaml(data, { noRefs: true, lineWidth: 1000 }).trimEnd();
}

/** The root keys of a block mapping, in file order; undefined for YAML written any other way. */
function rootEntries(yaml: string): RootEntry[] | undefined {
  const [, root, ...events] = parseEvents(yaml, {});
  if (root?.type !== EVENT_MAPPING || root.style !== COLLECTION_STYLE_BLOCK) return undefined;
  const entries: RootEntry[] = [];
  let depth = 0;
  let isKey = true;
  for (const event of events) {
    if (event.type === EVENT_POP) {
      depth--;
      continue;
    }
    if (depth === 0) {
      if (isKey) {
        if (event.type !== EVENT_SCALAR || event.valueStart < 0) return undefined;
        const before = event.valueStart - 1;
        const start = Math.max(yaml.lastIndexOf("\n", before), yaml.lastIndexOf("\r", before)) + 1;
        entries.push({ key: getScalarValue(yaml, event), start });
      } else if (event.type === EVENT_SCALAR && event.style === SCALAR_STYLE_PLAIN && event.valueEnd > 0) {
        entries[entries.length - 1].plainEnd = event.valueEnd;
      }
      isKey = !isKey;
    }
    if (event.type === EVENT_MAPPING || event.type === EVENT_SEQUENCE) depth++;
  }
  return entries;
}

/** The YAML with only the root keys whose value changed rewritten, removed, or added at the end. */
function editYaml(yaml: string, newline: string, stored: Frontmatter, data: Frontmatter): string | undefined {
  const entries = rootEntries(yaml);
  if (!entries) return undefined;
  const indent = /^[ \t]*/.exec(yaml.slice(entries[0].start))![0];
  const write = (key: string) => toYaml({ [key]: data[key] }).split("\n").map((line) => indent + line).join(newline);
  // Blank lines and comments below a value, which belong to what follows it.
  const below = new RegExp(`(?:[\\r\\n](?:[ \\t]{0,${indent.length}}#[^\\r\\n]*|[ \\t]*))*$`);

  let edited = yaml.slice(0, entries[0].start);
  for (const [index, { key, start, plainEnd }] of entries.entries()) {
    const text = yaml.slice(start, entries[index + 1]?.start);
    if (isDeepStrictEqual(stored[key], data[key])) {
      edited += text;
    } else if (!Object.hasOwn(data, key)) {
      edited += below.exec(text)![0].replace(/^(?:\r\n|\n|\r)/, "");
    } else {
      const value = write(key);
      edited += value + (plainEnd && !/[\r\n]/.test(value) ? yaml.slice(plainEnd, start + text.length) : below.exec(text)![0]);
    }
  }
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(stored, key)) edited += write(key) + newline;
  }
  return edited;
}

/**
 * The text of a profile file holding `data` and `prompt`. Other runtimes and the user
 * write in `source` too, so what a save does not change stays as written there: key order,
 * comments, quotes, and numbers YAML would print differently (`version: 1.10`, long ids).
 * A new file is written whole, and so is a block whose edited lines would not read back
 * as `data` (a flow mapping, an alias of a value that changed).
 */
export function profileFileText(source: string, data: Frontmatter, prompt: string): string {
  const { data: stored, rest } = parseFrontmatter(source);
  const block = /^(\uFEFF?---[ \t]*(\r\n|\n|\r))([^]*?)(---[ \t]*(?:\r\n|\n|\r)?)$/.exec(source.slice(0, source.length - rest.length));
  if (stored && block) {
    const [, opening, newline, yaml, closing] = block;
    const edited = editYaml(yaml, newline, stored, data);
    if (edited !== undefined) {
      const body = rest.trim() === prompt ? rest : `${newline}${prompt.replace(/\r\n|\n|\r/g, newline)}${newline}`;
      const text = opening + edited + closing + body;
      if (isDeepStrictEqual(parseFrontmatter(text).data, data)) return text;
    }
  }
  return `---\n${toYaml(data)}\n---\n\n${prompt}\n`;
}
