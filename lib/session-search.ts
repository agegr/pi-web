import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { SIDE_BOUNDARY_MESSAGE_TYPE, SIDE_SESSION_NAME } from "./session-family";
import { sliceText } from "./text-cut";
import type { SessionInfo } from "./types";

const MAX_RESULTS = 30;
// Also what bounds a single line: a pasted image or a tool result with one is
// megabytes of base64, which JSON.parse skims at about 0.4 ms per MiB.
const MAX_FILE_BYTES = 64 * 1024 * 1024;
// Only a cold cache comes near this: the first search after a start.
const TIME_BUDGET_MS = 10_000;
// The newest sessions are searched whether or not the cache can hold them. Past
// these, a full cache ends the search: what it cannot keep would be read from
// disk again on every keystroke.
const ALWAYS_SEARCHED = 500;

export interface SessionSearchResult {
  session: SessionInfo;
  entryId?: string;
  blockIndex: number;
  /** A title hit has no message entry to reveal. */
  titleMatch?: boolean;
  before: string;
  match: string;
  after: string;
}

export interface SessionSearchResponse {
  results: SessionSearchResult[];
  truncated: boolean;
}

/** One message's searchable text, with the content-array indexes the viewer needs. */
interface SessionMessage {
  entryId?: string;
  blocks: { blockIndex: number; text: string }[];
}

/**
 * How far one session has been read, and the text found on the way. The front end searches on
 * every keystroke, so reading transcripts again is the whole cost: a scan that stopped at a hit,
 * and a file that only grew since, are read on from `offset`, never from the start.
 */
interface SessionScan {
  /** Just past the last newline-terminated line in `messages`. */
  offset: number;
  /** The bytes before `offset`: a file rewritten in place no longer has them there. */
  sample: Buffer;
  messages: SessionMessage[];
  /** A last line without its newline yet: searched, and read again once the file grows. */
  unterminated?: SessionMessage;
  /** Whether the file holds the side-chat boundary: without it no title may match. */
  pastBoundary: boolean;
  /** Read to the end of the file, or to MAX_FILE_BYTES. */
  complete: boolean;
  /** The file is larger than MAX_FILE_BYTES: its tail was never searched. */
  capped: boolean;
}

interface FileStamp {
  mtimeMs: number;
  size: number;
  ino: number;
}

/** Never changed once stored, `modified` aside: two searches may read the same file on at once. */
interface CachedSession {
  scan: SessionScan;
  stamp: FileStamp;
  modified: string;
  textChars: number;
  /** Read as a side chat, so only what follows the boundary was kept. */
  side: boolean;
}

const RESUME_SAMPLE_BYTES = 512;
/** Read this much at a time: at the default 64 KB, a library of 870 MB took 14,000 trips through the event loop. */
const READ_CHUNK_BYTES = 512 * 1024;
/** The role comes right after the entry's ids and time. */
const ROLE_WINDOW_BYTES = 512;
const ROLE_KEY = Buffer.from('"message":{"role":"');
const USER_ROLE = Buffer.from('user"');
const ASSISTANT_ROLE = Buffer.from('assistant"');
const REPLY_CONTENT = Buffer.from('assistant","content":[');
const TEXT_BLOCK = Buffer.from('"type":"text"');

// 32 Mi units of text plus the flat per-message and per-block allowance below, about
// three times the largest library measured (10.4 M text units), and the cap the issue
// asked to keep low. A scan runs newest first and, past ALWAYS_SEARCHED, stops at the
// first session with no room here, so the newest sessions are the ones to keep.
const CACHE_TEXT_CHARS = 32 * 1024 * 1024;
const cache = { sessions: new Map<string, CachedSession>(), textChars: 0 };

function dropCached(path: string) {
  const entry = cache.sessions.get(path);
  if (!entry) return;
  cache.sessions.delete(path);
  cache.textChars -= entry.textChars;
}

/** Forget the sessions the current listing no longer shows. */
function pruneCache(live: ReadonlySet<string>) {
  for (const path of cache.sessions.keys()) if (!live.has(path)) dropCached(path);
}

async function fileStamp(path: string): Promise<FileStamp | undefined> {
  try {
    const { mtimeMs, size, ino } = await stat(path);
    return { mtimeMs, size, ino };
  } catch {
    return undefined;
  }
}

/** Whether the bytes before `scan.offset` are still the ones that were read. */
async function holdsSample(path: string, scan: SessionScan): Promise<boolean> {
  const handle = await open(path, "r").catch(() => undefined);
  if (!handle) return false;
  try {
    const bytes = Buffer.alloc(scan.sample.length);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, scan.offset - bytes.length);
    return bytesRead === bytes.length && bytes.equals(scan.sample);
  } catch {
    return false;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function newScan(side: boolean): SessionScan {
  return { offset: 0, sample: Buffer.alloc(0), messages: [], pastBoundary: !side, complete: false, capped: false };
}

/**
 * Where to go on with a session: what is cached while its file still holds the bytes that were
 * read, else from the start. A replacement can keep the old size and mtime, so check the inode
 * before reusing any scan. A larger file needs a known inode and the same bytes
 * before the offset. The listing must also ask for it the same way: a session listed once without
 * its side relation (a failed relation read) kept its inherited history, which the side chat must
 * not match.
 */
async function resumeScan(path: string, stamp: FileStamp | undefined, side: boolean): Promise<SessionScan> {
  const entry = cache.sessions.get(path);
  if (!entry) return newScan(side);
  const { scan } = entry;
  if (stamp && entry.side === side && stamp.ino === entry.stamp.ino) {
    if (stamp.mtimeMs === entry.stamp.mtimeMs && stamp.size === entry.stamp.size) return scan;
    if (stamp.size > entry.stamp.size && stamp.size >= scan.offset && scan.offset > 0
      && stamp.ino > 0 && await holdsSample(path, scan)) {
      // Past the cap nothing is read, however much is appended.
      return scan.capped ? scan : { ...scan, unterminated: undefined, complete: false };
    }
  }
  // Another search may have stored a newer read while this one compared the bytes.
  if (cache.sessions.get(path) === entry) dropCached(path);
  return newScan(side);
}

/** What the messages cost to hold: their text, plus an allowance for each message and block, so a
 *  file of one-word messages cannot hide its overhead behind a small character count. */
function textSize(messages: readonly SessionMessage[]): number {
  return messages.reduce(
    (total, message) => total + 64 + (message.entryId?.length ?? 0) + message.blocks.reduce((sum, block) => sum + 16 + block.text.length, 0),
    0,
  );
}

/** Returns false when newer sessions leave no room for this one: the cache is full. */
function rememberScan(path: string, stamp: FileStamp, modified: string, side: boolean, scan: SessionScan): boolean {
  const textChars = textSize(scan.messages) + (scan.unterminated ? textSize([scan.unterminated]) : 0);
  // Never evict the rest for one session that would not fit on its own.
  if (textChars > CACHE_TEXT_CHARS) return true;
  const existing = cache.sessions.get(path);
  const projected = cache.textChars - (existing?.textChars ?? 0) + textChars;
  if (projected > CACHE_TEXT_CHARS) {
    // Only sessions older than this one may be dropped. `modified` is the UTC ISO
    // string session-reader builds, so comparing strings orders it. A session read
    // twice is not old because it was stored last, and once a library outgrows the
    // bound, dropping a newer session makes the next keystroke read it again: the
    // thrash the bound exists to prevent. If the older entries cannot free enough,
    // store nothing else. Nothing is copied until some entry qualifies.
    const older: [string, CachedSession][] = [];
    for (const entry of cache.sessions) if (entry[0] !== path && entry[1].modified < modified) older.push(entry);
    older.sort((left, right) => (left[1].modified < right[1].modified ? -1 : left[1].modified > right[1].modified ? 1 : 0));
    let needed = projected - CACHE_TEXT_CHARS;
    let count = 0;
    while (count < older.length && needed > 0) needed -= older[count++][1].textChars;
    if (needed > 0) return false;
    for (let index = 0; index < count; index++) dropCached(older[index][0]);
  }
  dropCached(path);
  cache.sessions.set(path, { scan, stamp, modified, textChars, side });
  cache.textChars += textChars;
  return true;
}
/** The text blocks of a message, with their index in the original content array. */
function textBlocks(content: unknown) {
  const blocks = typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
  return blocks.flatMap((block, blockIndex) =>
    block?.type === "text" && typeof block.text === "string" ? [{ blockIndex, text: block.text as string }] : [],
  );
}

function messageText(message: SessionMessage): string {
  return message.blocks.length === 1 ? message.blocks[0].text : message.blocks.map((block) => block.text).join("\n");
}

/** Where a match sits: its block, plus 80 characters either side with whitespace folded. */
function snippet(text: string, match: RegExpExecArray, blocks: readonly { blockIndex: number; text: string }[]) {
  const start = match.index;
  const end = start + match[0].length;
  let blockOffset = 0;
  const block = blocks.find((item) => {
    const blockEnd = blockOffset + item.text.length;
    blockOffset = blockEnd + 1;
    return start <= blockEnd;
  });
  return {
    blockIndex: block!.blockIndex,
    before: (start > 80 ? "..." : "") + sliceText(text, start - 80, start).replace(/\s+/g, " ").trimStart(),
    match: match[0].replace(/\s+/g, " "),
    after: sliceText(text, end, end + 80).replace(/\s+/g, " ").trimEnd() + (end + 80 < text.length ? "..." : ""),
  };
}

/**
 * Matches one session's messages, from a fresh scan or from the cache: the row shows
 * the first term's first hit, the other terms only have to appear somewhere.
 */
function sessionMatcher(session: SessionInfo, matchers: readonly RegExp[]) {
  let hit: SessionSearchResult | undefined;
  let pending = matchers.slice(1);
  return {
    step(message: SessionMessage): boolean {
      const text = messageText(message);
      pending = pending.filter((matcher) => !matcher.test(text));
      if (!hit) {
        const match = matchers[0].exec(text);
        if (match) {
          hit = {
            session,
            ...(message.entryId !== undefined ? { entryId: message.entryId } : {}),
            ...snippet(text, match, message.blocks),
          };
        }
      }
      return hit !== undefined && pending.length === 0;
    },
    result(): SessionSearchResult | undefined {
      return hit && pending.length === 0 ? hit : undefined;
    },
  };
}

/**
 * Whether a line holds nothing to search, from its bytes alone: another role's message (a tool's
 * result), or a reply of nothing but thinking and tool calls. Together that is most of a session
 * file, and decoding and parsing it was most of a first search. The quotes inside any text are
 * escaped, so these bytes are only ever the keys themselves. A line written in another order is parsed.
 */
function holdsNoText(line: Buffer): boolean {
  const key = line.subarray(0, ROLE_WINDOW_BYTES).indexOf(ROLE_KEY);
  if (key === -1) return false;
  const rest = line.subarray(key + ROLE_KEY.length);
  if (rest.subarray(0, USER_ROLE.length).equals(USER_ROLE)) return false;
  if (rest.subarray(0, REPLY_CONTENT.length).equals(REPLY_CONTENT)) return !rest.includes(TEXT_BLOCK);
  return !rest.subarray(0, ASSISTANT_ROLE.length).equals(ASSISTANT_ROLE);
}

/** The searchable message on one line of a session file, or null; `scan` learns of the boundary. */
function lineMessage(line: Buffer, scan: { pastBoundary: boolean }): SessionMessage | null {
  if (!scan.pastBoundary && !line.includes(SIDE_BOUNDARY_MESSAGE_TYPE)) return null;
  if (holdsNoText(line)) return null;
  let entry;
  try { entry = JSON.parse(line.toString("utf8")); } catch { return null; }
  // The boundary itself is boilerplate, never a hit.
  if (entry?.type === "custom_message" && entry?.customType === SIDE_BOUNDARY_MESSAGE_TYPE) {
    scan.pastBoundary = true;
    return null;
  }
  if (!scan.pastBoundary) return null;
  if (entry?.type !== "message" || !["user", "assistant"].includes(entry.message?.role)) return null;
  const blocks = textBlocks(entry.message.content);
  if (!blocks.length) return null;
  return { ...(typeof entry.id === "string" ? { entryId: entry.id } : {}), blocks };
}

/**
 * Reads a session on from where `from` stopped, in file order, until `step` has what it needs. A
 * side chat copies its parent's whole history first, so lines before its boundary are dropped
 * before parsing; other sessions have no boundary and search everything. `truncated`: the read
 * was cut short, and the scan returned is as far as it got.
 */
async function readOn(
  path: string,
  from: SessionScan,
  signal: AbortSignal,
  deadline: number,
  step: (message: SessionMessage) => boolean,
): Promise<{ scan: SessionScan; found: boolean; truncated: boolean }> {
  const scan: SessionScan = { ...from, messages: [...from.messages] };
  const stream = createReadStream(path, { start: scan.offset, end: MAX_FILE_BYTES - 1, signal, highWaterMark: READ_CHUNK_BYTES });
  let pending: Buffer[] = [];
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      let start = 0;
      for (let newline = chunk.indexOf(10); newline !== -1; newline = chunk.indexOf(10, start)) {
        if (signal.aborted || Date.now() >= deadline) return { scan, found: false, truncated: true };
        pending.push(chunk.subarray(start, newline + 1));
        const line = pending.length === 1 ? pending[0] : Buffer.concat(pending);
        pending = [];
        start = newline + 1;
        const message = lineMessage(line, scan);
        scan.offset += line.length;
        // A long line is the whole sample; copied out of its chunk once the read stops.
        scan.sample = line.length >= RESUME_SAMPLE_BYTES
          ? line.subarray(-RESUME_SAMPLE_BYTES)
          : Buffer.concat([scan.sample, line]).subarray(-RESUME_SAMPLE_BYTES);
        if (!message) continue;
        scan.messages.push(message);
        if (step(message)) return { scan, found: true, truncated: false };
      }
      if (start < chunk.length) pending.push(chunk.subarray(start));
    }
  } catch {
    // Missing/unreadable files and interrupted reads must not hide other results.
    return { scan, found: false, truncated: true };
  } finally {
    stream.destroy();
    scan.sample = Buffer.from(scan.sample);
  }
  if (pending.length) {
    if (signal.aborted || Date.now() >= deadline) return { scan, found: false, truncated: true };
    scan.unterminated = lineMessage(Buffer.concat(pending), scan) ?? undefined;
  }
  scan.complete = true;
  scan.capped = from.offset + stream.bytesRead >= MAX_FILE_BYTES;
  return { scan, found: scan.unterminated ? step(scan.unterminated) : false, truncated: false };
}
// Whitespace separates terms and every term must appear somewhere in the session; a
// double-quoted run stays one exact phrase. A quote opens a phrase only at the start of
// a term, so `foo"bar` stays literal; an unclosed quote reads to the end of the query.
function parseTerms(query: string): string[] {
  const terms: string[] = [];
  let current = "";
  let quoted = false;
  for (const char of query) {
    if (char === '"' && (quoted || !current)) {
      if (quoted && current) terms.push(current);
      if (quoted) current = "";
      quoted = !quoted;
    } else if (!quoted && /\s/.test(char)) {
      if (current) terms.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) terms.push(current);
  return terms;
}

// ponytail: scan recent files without an index; add indexing if measured latency warrants it.
export async function searchSessionContents(
  sessions: readonly SessionInfo[],
  query: string,
  requestSignal?: AbortSignal,
): Promise<SessionSearchResponse> {
  const response: SessionSearchResponse = { results: [], truncated: false };
  const needle = query.trim();
  if (!needle) return response;
  if (needle.length > 200) throw new RangeError("Search query exceeds 200 characters");
  // A query of nothing but quotes (`""`) holds no term: search it as one literal string.
  const terms = parseTerms(needle);
  // Escape every operator: each term is literal, with offsets in the original text.
  const matchers = [...new Set(terms.length ? terms : [needle])]
    .map((term) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  const deadline = Date.now() + TIME_BUDGET_MS;
  const timeout = AbortSignal.timeout(TIME_BUDGET_MS);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  const sessionIds = new Set(sessions.map((session) => session.id));
  const candidates = sessions
    .filter((session) => !session.transient && session.path)
    // A side chat whose parent is gone has no family row in the sidebar either:
    // a hit here could not be opened.
    .filter((session) => session.relation?.kind !== "side" || sessionIds.has(session.relation.parentSessionId))
    .sort((a, b) => b.modified.localeCompare(a.modified));

  pruneCache(new Set(candidates.map((session) => session.path)));

  let cacheFull = false;
  for (const [index, session] of candidates.entries()) {
    if (response.results.length >= MAX_RESULTS || signal.aborted || Date.now() >= deadline || cacheFull) {
      response.truncated = true;
      break;
    }
    const matcher = sessionMatcher(session, matchers);
    const side = session.relation?.kind === "side";
    // Stamp before reading: an append that lands mid-read belongs to the next read,
    // not to the entry stored under this stamp.
    const stamp = await fileStamp(session.path);
    let scan = await resumeScan(session.path, stamp, side);
    const cached = cache.sessions.get(session.path);
    if (cached) cached.modified = session.modified;
    let found = false;
    let truncated = false;

    for (const message of scan.unterminated ? [...scan.messages, scan.unterminated] : scan.messages) {
      if (signal.aborted || Date.now() >= deadline) {
        truncated = true;
        break;
      }
      if (matcher.step(message)) {
        found = true;
        break;
      }
    }
    if (!found && !truncated && !scan.complete) {
      ({ scan, found, truncated } = await readOn(session.path, scan, signal, deadline, matcher.step));
      const stored = stamp ? rememberScan(session.path, stamp, session.modified, side, scan) : true;
      // Only a session past the newest ALWAYS_SEARCHED, read to its end, ends the search when
      // it does not fit: one of the newest is read every time anyway, and smaller, older
      // sessions may still have room.
      if (!stored && !found && !truncated && index >= ALWAYS_SEARCHED) cacheFull = true;
    }
    if (truncated) response.truncated = true;
    const { pastBoundary } = scan;
    const tailUnread = scan.capped;
    const hit = found ? matcher.result() : undefined;
    if (hit) response.results.push(hit);
    if (!found && tailUnread) response.truncated = true;
    // Preserve message navigation when both body and title match. The catalogue
    // already carries the displayed name (including session_info names), so a
    // title hit is a fallback only when the transcript has no match.
    if (!found && pastBoundary && !signal.aborted && Date.now() < deadline) {
      // A side chat's firstMessage is its inherited first question, and its name
      // may still be the app's placeholder: neither stands in for a title hit.
      const title = session.relation?.kind === "side"
        ? (session.name && session.name !== SIDE_SESSION_NAME ? session.name : "")
        : session.name || session.firstMessage || "";
      // Every term has to be in the title too: half the terms there and half in the body is no hit.
      const titleHit = matchers.every((matcher) => matcher.test(title)) ? matchers[0].exec(title) : null;
      if (titleHit) {
        response.results.push({
          session,
          blockIndex: 0,
          titleMatch: true,
          before: title.slice(0, titleHit.index),
          match: titleHit[0],
          after: title.slice(titleHit.index + titleHit[0].length),
        });
      }
    }
  }
  return response;
}
