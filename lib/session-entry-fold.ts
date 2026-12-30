/**
 * What a fold reads of a live `SessionManager`: pi's public API, so a fake in
 * a test can stand in for it.
 */
export interface FoldableSession<E extends { id: string; parentId: string | null }> {
  getEntries(): readonly E[];
  getEntryCount(): number;
  getLeafEntry(): E | undefined;
  getEntry(id: string): E | undefined;
}

interface FoldCursor<E, S> {
  count: number;
  last: E | undefined;
  state: S;
  scope?: string;
}

/**
 * The entries appended after `last`, in file order, when the session only grew
 * by `added` entries along its leaf: walking up from the leaf, `added` steps
 * must land on `last` itself (the same object, so a reloaded file never
 * matches). Anything else (a branch moved the leaf, a rewrite) is undefined.
 * pi appends only under the leaf and a parent is always older than its child,
 * so those steps are exactly the new entries.
 */
function appendedAlongLeaf<E extends { id: string; parentId: string | null }>(
  session: FoldableSession<E>,
  last: E | undefined,
  added: number,
): E[] | undefined {
  if (added === 0) return !last || session.getEntry(last.id) === last ? [] : undefined;
  const fresh: E[] = [];
  let current = session.getLeafEntry();
  while (current && fresh.length < added) {
    fresh.push(current);
    current = current.parentId ? session.getEntry(current.parentId) : undefined;
  }
  return fresh.length === added && current === last ? fresh.reverse() : undefined;
}

/**
 * `step` over every entry of a live session in file order, kept per session in
 * `cursors` and carried on over only the entries appended since. A run appends
 * an entry per model step and status reads poll throughout, so a fold over the
 * whole history on each read grows with the session; this one reads only what
 * is new (a few `getEntry()` calls) and recomputes when the history changed
 * any other way. `state` is the cache's own: callers only read it.
 */
export function foldSessionEntries<E extends { id: string; parentId: string | null }, S>(
  session: FoldableSession<E>,
  cursors: WeakMap<object, FoldCursor<E, S>>,
  initial: () => S,
  step: (state: S, entry: E) => void,
  // A change to which entries count also changes the contribution of old entries.
  scope?: string,
): S {
  const count = session.getEntryCount();
  const cursor = cursors.get(session);
  if (cursor && cursor.scope === scope && count >= cursor.count) {
    const fresh = appendedAlongLeaf(session, cursor.last, count - cursor.count);
    if (fresh) {
      for (const entry of fresh) step(cursor.state, entry);
      cursor.count = count;
      cursor.last = fresh.at(-1) ?? cursor.last;
      return cursor.state;
    }
  }
  const entries = session.getEntries();
  const state = initial();
  for (const entry of entries) step(state, entry);
  cursors.set(session, { count: entries.length, last: entries.at(-1), state, scope });
  return state;
}

/**
 * `compute()` once per state of a session: reused while the entry count and
 * the leaf entry (the object, which a reloaded file replaces) stay the same,
 * with the same `extra` keys. Entries are only appended, so those name the
 * entries and the branch a read sees.
 */
export function memoBySessionState<T>(
  session: { getEntryCount(): number; getLeafEntry(): unknown },
  memos: WeakMap<object, { key: readonly unknown[]; value: T }>,
  extra: readonly unknown[],
  compute: () => T,
): T {
  const key = [session.getEntryCount(), session.getLeafEntry(), ...extra];
  const memo = memos.get(session);
  if (memo && memo.key.length === key.length && memo.key.every((part, index) => part === key[index])) return memo.value;
  const value = compute();
  memos.set(session, { key, value });
  return value;
}
