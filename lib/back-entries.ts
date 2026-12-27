/**
 * Android's Back for a browser that does not pass it to a CloseWatcher: a
 * history entry stands for each open layer, so Back takes the entry instead of
 * leaving the page. The address never follows these entries. It belongs to the
 * session shown, which can change while a layer is open, so every step over one
 * writes the current address and router state to where it lands, and Next's
 * router never hears of it.
 */

interface HistoryEntryLike { index: number }
interface NavigationLike extends EventTarget {
  currentEntry: HistoryEntryLike | null;
}
export interface BackWindow extends EventTarget {
  navigation?: NavigationLike;
  history: Pick<History, "state" | "pushState" | "replaceState" | "go">;
  location: Pick<Location, "href">;
}

interface Layer { close: () => void }
/** An entry of ours. Without a layer it is only passed over, never stopped at. */
interface Held { index: number; layer: Layer | null }

export function createBackEntries(win: BackWindow, navigation: NavigationLike) {
  /** Open layers that have no entry yet, oldest first. */
  let waiting: Layer[] = [];
  /** Oldest first. Those past the current entry are what Forward would reach. */
  let held: Held[] = [];
  let leaving = false;
  let scheduled = false;
  const indexNow = () => navigation.currentEntry?.index ?? -1;
  let index = indexNow();
  let here = { state: win.history.state as unknown, url: win.location.href };
  const remember = () => { here = { state: win.history.state, url: win.location.href }; };

  const settle = () => {
    scheduled = false;
    if (leaving) return;
    for (const layer of waiting.splice(0)) {
      const current = held.find((entry) => entry.index === index);
      // The entry of a layer that just closed serves the one that replaces it.
      if (current && !current.layer) current.layer = layer;
      else {
        win.history.pushState(win.history.state, "");
        held.push({ index, layer });
      }
    }
    // Only from the entry itself: Settings' levels may stand above it, and the
    // step down from them is theirs.
    let below = index;
    while (held.some((entry) => entry.index === below && !entry.layer)) below -= 1;
    if (below === index) return;
    leaving = true;
    win.history.go(below - index);
  };
  // After the commit, so layers that close and open in one share an entry.
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(settle);
  };

  navigation.addEventListener("currententrychange", (event) => {
    const type = (event as Event & { navigationType?: string | null }).navigationType;
    // popstate follows a traversal and needs to know where it came from.
    if (type === "traverse") return;
    index = indexNow();
    remember();
    if (type !== "push") return;
    // A push drops everything ahead, and a step that was under way.
    held = held.filter((entry) => entry.index < index);
    if (leaving) {
      leaving = false;
      schedule();
    }
  });

  win.addEventListener("popstate", (event) => {
    const from = index;
    index = indexNow();
    const passed = held.filter((entry) => entry.index > index && entry.layer);
    const ontoOurs = index > from && held.some((entry) => entry.index === index);
    const ours = leaving || passed.length > 0 || ontoOurs;
    leaving = false;
    if (ours) {
      // Not for the router, which would drop a session's address still on its
      // way, nor for Settings, which listens for the levels it pushed.
      event.stopImmediatePropagation();
      win.history.replaceState(here.state, "", here.url);
    } else {
      remember();
    }
    for (const entry of passed.reverse()) {
      const { layer } = entry;
      entry.layer = null;
      layer?.close();
    }
    schedule();
  });

  /** Hold Back for a layer. `close` is called once at most; the result gives Back up. */
  const hold = (close: () => void): (() => void) => {
    const layer: Layer = { close };
    waiting.push(layer);
    schedule();
    return () => {
      waiting = waiting.filter((item) => item !== layer);
      const entry = held.find((item) => item.layer === layer);
      if (entry) entry.layer = null;
      schedule();
    };
  };
  /** Go back over entries someone else pushed. A layer waits for the landing. */
  const drop = (count: number) => {
    leaving = true;
    win.history.go(-count);
  };
  return { hold, drop };
}

/**
 * Whether Back needs these entries: on Android, unless the browser is Chrome
 * itself. Chromium hands Back to a CloseWatcher in Chrome's own Android UI, so
 * a browser with a UI of its own (Opera, #2228) has the constructor and never
 * fires it. Only the user agent tells them apart; the others add a product.
 */
export function backNeedsEntries(userAgent: string, hasCloseWatcher: boolean): boolean {
  if (!/\bAndroid\b/.test(userAgent)) return false;
  return !hasCloseWatcher || !/like Gecko\) Chrome\/[\d.]+ (Mobile )?Safari\/[\d.]+$/.test(userAgent);
}

let pageEntries: ReturnType<typeof createBackEntries> | undefined;

/**
 * Decide it for this page. `instrumentation-client.ts` calls this before
 * hydration, so our popstate listener is ahead of the router's: on `window`,
 * listeners run in the order they were added, capture or not.
 */
export function startBackEntries(): void {
  const win = window as unknown as BackWindow;
  if (win.navigation && backNeedsEntries(navigator.userAgent, "CloseWatcher" in window)) {
    pageEntries ??= createBackEntries(win, win.navigation);
  }
}

export function pageBackEntries(): ReturnType<typeof createBackEntries> | undefined {
  return pageEntries;
}

/** Go back over `count` entries the caller pushed itself (Settings' levels). */
export function dropPageEntries(count: number): void {
  if (pageEntries) pageEntries.drop(count);
  else window.history.go(-count);
}
