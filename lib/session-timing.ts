import { foldSessionEntries, type FoldableSession } from "./session-entry-fold";

interface TimingEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: { role?: string };
}

/**
 * Estimate active wall-clock time from the append-only session log.
 *
 * Raw entries preserve compacted history and every executed branch exactly
 * once. Gaps ending at user messages are treated as human idle. User-initiated
 * bash entries are also boundaries because the log records only their finish
 * time, so counting the incoming gap could include arbitrary human idle.
 */
export function computeSessionTotalActiveMs(entries: readonly TimingEntry[]): number {
  const timing: TimingState = { totalActiveMs: 0, previousTimestamp: undefined };
  for (const entry of entries) addTimingEntry(timing, entry);
  return timing.totalActiveMs;
}

interface TimingState {
  totalActiveMs: number;
  previousTimestamp: number | undefined;
}

function addTimingEntry(timing: TimingState, entry: TimingEntry): void {
  if (!isTimingEntry(entry.type)) return;

  const timestamp = Date.parse(entry.timestamp);
  if (!Number.isFinite(timestamp)) return;

  const role = entry.type === "message" ? entry.message?.role : undefined;
  if (role !== "user" && role !== "bashExecution"
    && timing.previousTimestamp !== undefined && timestamp > timing.previousTimestamp) {
    timing.totalActiveMs += timestamp - timing.previousTimestamp;
  }
  timing.previousTimestamp = timestamp;
}

function isTimingEntry(type: string): boolean {
  return type === "message"
    || type === "compaction"
    || type === "branch_summary"
    || type === "custom_message";
}

const activeMsBySession = new WeakMap<object, { count: number; last: TimingEntry | undefined; state: TimingState }>();
// The live status route always asks for the whole file, even for a side chat.
// Keep that cursor warm independently of the switcher's own-time cursor.
const sideActiveMsBySession = new WeakMap<object, { count: number; last: TimingEntry | undefined; state: TimingState }>();

/**
 * `computeSessionTotalActiveMs()` over a live session manager, carried on over
 * the entries appended since the last read.
 *
 * The status reads that carry the value to the Session Info panel poll every
 * 600 ms while a prompt settles and every 15 s while a run is active, and each
 * model step's usage read asks too, so parsing every timestamp on each of them
 * grew with the transcript (#1334): 2.9 ms at 20k entries, 8.8 ms at 60k. Entries
 * are only appended, so the fold reads just the new ones; a rewrite that changes
 * the history recomputes (`foldSessionEntries()`).
 */
export function computeLiveSessionTotalActiveMs(manager: FoldableSession<TimingEntry>, createdAt?: string): number {
  return foldSessionEntries(
    manager,
    createdAt ? sideActiveMsBySession : activeMsBySession,
    (): TimingState => ({ totalActiveMs: 0, previousTimestamp: undefined }),
    (timing, entry) => {
      if (!createdAt || (entry.timestamp ?? "") > createdAt) addTimingEntry(timing, entry);
    },
    createdAt,
  ).totalActiveMs;
}
