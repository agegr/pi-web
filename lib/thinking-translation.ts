export const THINKING_TRANSLATION_SEGMENT_LIMIT = 2_000;
export const THINKING_TRANSLATION_SOURCE_LIMIT = 100_000;

// A conservative lexical filter, not a classifier for arbitrary mixed-language input.
const tokens = /<[^<>\r\n]*>|"[^"\r\n]*"|'[^'\r\n]*'|[^\s]+/g;
const protectedToken = /[\\/]|^<|^["']|\b(?:www\.|mailto:)|^(?:Dockerfile|Makefile|README|LICENSE|CHANGELOG)(?:[.,:;!?)]|$)|[\w@-]\.[a-z\d_]{1,16}(?![\w-])/i;

function protectedTokens(text: string) {
  return [...text.matchAll(tokens)].filter((match) => protectedToken.test(match[0]));
}
const codeLine = /^(?:[ \t]{4}|\t)|^\s*(?:[$>%#](?:\s|!)|[-+]{3}|[{}[\]]|(?:\$?\s*)?(?:sudo|git|npm|npx|pnpm|yarn|node|uvx?|cargo|rustc|go\s+(?:build|run|test|fmt|mod|vet|install)|python\d*|pip\d*|curl|wget|cd|ls|cat|grep|rg|find|echo|docker|kubectl|systemctl|journalctl|ssh|bash|sh|make|chmod|mkdir|rm|mv|cp|export|source|set|SELECT|INSERT|UPDATE|DELETE|FROM|def|class|import|const|let|var|function|return|async|await|if|for|while)\b|[\w.$-]+\s*=)|(?:=>|[;{}|]|\s(?:--\w|&&|\|\||>>?|2>&1))|\b[\w$.]+\(/;

export function isThinkingProse(text: string): boolean {
  const latin = text.match(/[a-z]/gi)?.length ?? 0;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return text === text.trim() && !/[\r\n`\x00-\x1f\x7f]|\p{Surrogate}/u.test(text)
    && latin > han * 2 && !codeLine.test(text) && !protectedTokens(text).length && /[a-z]{2,}.*\b[a-z]{2,}/i.test(text);
}

type Segment = { start: number; end: number; text: string };
type Fence = { mark: string; size: number };
type Plan = {
  identity: string; epoch: number; prefix: string; length: number; finished: boolean;
  offset: number; fence?: Fence; inline: number; segments: Segment[];
};

function boundedEnd(text: string, end: number) {
  const a = text.charCodeAt(end - 1);
  const b = text.charCodeAt(end);
  return a >= 0xd800 && a <= 0xdbff && b >= 0xdc00 && b <= 0xdfff ? end - 1 : end;
}

export function advanceThinkingPlan(previous: Plan | null, identity: string, source: string, finished: boolean): Plan {
  const length = source.length;
  const append = previous?.identity === identity && length >= previous.length && source.startsWith(previous.prefix);
  const cap = boundedEnd(source, Math.min(length, THINKING_TRANSLATION_SOURCE_LIMIT));
  if (append && length === previous.length && finished === previous.finished && cap === previous.prefix.length) return previous;
  // A detached, bounded copy prevents a slice of huge thinking from pinning an old streamed chunk.
  const prefix: string = append && cap === previous.prefix.length
    ? previous.prefix : JSON.parse(JSON.stringify(source.slice(0, cap)));
  let offset = append ? previous.offset : 0;
  let fence = append ? previous.fence : undefined;
  let inline = append ? previous.inline : 0;
  let segments = append ? previous.segments : [];
  const added: Segment[] = [];
  function add(start: number, end: number) {
    while (start < end) {
      let limit = boundedEnd(prefix, Math.min(start + THINKING_TRANSLATION_SEGMENT_LIMIT, end));
      // Give the opening one stable sentence boundary shared by folded and expanded views.
      if (!segments.length && !added.length) {
        const sentence = /[.!?](?=\s|$)/.exec(prefix.slice(start, limit));
        if (sentence) limit = start + sentence.index + 1;
      }
      // Keep long unbroken tokens verbatim; never slice a token into requests.
      let cut = limit;
      if (limit < end && !/[.!?]$/.test(prefix.slice(start, limit))) {
        while (cut > start && !/\s/.test(prefix[cut])) cut--;
        if (cut === start) {
          start = limit;
          while (start < end && !/\s/.test(prefix[start])) start++;
          continue;
        }
      }
      const raw = prefix.slice(start, cut);
      const text = raw.trim();
      if (isThinkingProse(text)) {
        const at = start + raw.indexOf(text);
        added.push({ start: at, end: at + text.length, text: JSON.parse(JSON.stringify(text)) });
      }
      start = cut;
    }
  }
  while (offset < cap) {
    const lf = prefix.indexOf("\n", offset);
    // A pause is not completion: it might be inside a URL, code span or command.
    const openingBoundary = lf === -1 && !finished && !fence && !inline && !segments.length && !added.length
      && isThinkingProse(prefix.slice(offset).trim())
      ? /[.!?](?=\s|$)/.exec(prefix.slice(offset)) : null;
    if (lf === -1 && (!finished || cap < length) && !openingBoundary) break;
    const end = openingBoundary ? offset + openingBoundary.index + 1 : lf === -1 ? cap : lf;
    // CR belongs to the separator, not the line grammar; keep the original offsets.
    const line = prefix.slice(offset, prefix[end - 1] === "\r" ? end - 1 : end);
    const marker = isThinkingFence(line, fence) && !inline
      ? /^(?:\s*>\s*)*\s*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(line) : null;
    if (marker) {
      fence = fence ? undefined : { mark: marker[1][0], size: marker[1].length };
    } else if (!fence) {
      // Track backtick runs across line breaks. Unmatched spans (and their line) stay original.
      let proseStart = inline ? -1 : 0;
      const prose: [number, number][] = [];
      for (const run of line.matchAll(/`+/g)) {
        const index = run.index!;
        if (!inline) {
          prose.push([proseStart, index]);
          inline = run[0].length;
        } else if (run[0].length === inline) {
          inline = 0;
          proseStart = index + run[0].length;
        }
      }
      if (!inline) {
        prose.push([proseStart, line.length]);
        // Code punctuation inside a protected span is not evidence that the prose is code.
        const outsideCode = prose.map(([start, end]) => start < 0 ? "" : line.slice(start, end)).join(" ");
        for (const [start, end] of codeLine.test(outsideCode) ? [] : prose) {
          if (start < 0) continue;
          let cursor = start;
          for (const match of protectedTokens(line.slice(start, end))) {
            const index = start + match.index!;
            add(offset + cursor, offset + index);
            cursor = index + match[0].length;
          }
          add(offset + cursor, offset + end);
        }
      }
    }
    offset = lf === -1 ? end : lf + 1;
    if (openingBoundary) break;
  }
  if (added.length) segments = segments.concat(added);
  return { identity, epoch: append ? previous.epoch : (previous?.epoch ?? 0) + 1, prefix, length, finished, offset, fence, inline, segments };
}

export function isThinkingFence(line: string, fence: Fence | undefined): boolean {
  const marker = /^(?:\s*>\s*)*\s*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(line);
  return !!marker && (!fence || (marker[1][0] === fence.mark && marker[1].length >= fence.size && !marker[2].trim()));
}

/** Use the same protected, committed opening in either display mode. */
export function openingThinkingSegment(source: string, finished: boolean): Segment | null {
  return advanceThinkingPlan(null, "opening", source, finished).segments[0] ?? null;
}

export function renderThinkingTranslation(source: string, segments: Segment[], translations: (string | undefined)[]): string {
  if (!translations.length) return source;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < translations.length; i++) {
    const segment = segments[i];
    if (!segment || translations[i] === undefined) continue;
    parts.push(source.slice(start, segment.start), translations[i]!);
    start = segment.end;
  }
  return parts.join("") + source.slice(start);
}

/** The collapsed header: the opening's translation, else its original. Never a second paragraph. */
export function thinkingOpeningPreview(source: string, segments: Segment[], translations: (string | undefined)[]): string {
  const opening = openingThinkingSegment(source, true);
  if (!opening) return "";
  // A whole-line segment that contains the sentence is the success the header reuses.
  const index = segments.findIndex(segment => segment.start <= opening.start && segment.end >= opening.end);
  const text = (index >= 0 ? translations[index] : undefined) ?? source.slice(opening.start, opening.end);
  return text.replace(/\s+/g, " ").trim();
}
