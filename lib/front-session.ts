import { shouldShowBrowserNotification } from "./browser-notifications";

type Locks = Pick<LockManager, "request" | "query">;

const lockName = (sessionId: string) => `pi-web:session-in-front:${sessionId}`;

/**
 * Which session the person is looking at, for this browser's other pages: they hear of every
 * session's notifications, and must not announce the one that is in front of the person already.
 * The page in front holds a Web Lock named after its session. A note left when a run ends would
 * come too late, the other pages hearing of it at the same moment; and the browser gives the lock
 * back when the page is closed or crashes.
 */
export function createFrontSession(
  locks: Locks | undefined = navigator.locks,
  inFront: () => boolean = () => !shouldShowBrowserNotification(),
) {
  let shown: string | null = null;
  let held: { sessionId: string; release: () => void; released: Promise<unknown> } | null = null;

  const update = () => {
    const sessionId = inFront() ? shown : null;
    if (!locks || (held?.sessionId ?? null) === sessionId) return;
    held?.release();
    held = null;
    if (sessionId === null) return;
    let release = () => {};
    const until = new Promise<void>((resolve) => { release = resolve; });
    // Shared: a second window with the session does not wait for the first.
    const released = locks.request(lockName(sessionId), { mode: "shared" }, () => until).catch(() => {});
    held = { sessionId, release, released };
  };

  return {
    /** The session this page shows. */
    show(sessionId: string | null) {
      shown = sessionId;
      update();
    },
    /** The page may have come to the front or left it. */
    update,
    async isInFront(sessionId: string): Promise<boolean> {
      // Leaving the window from inside a frame of the page sends no event.
      const mine = held;
      update();
      if (held !== mine) await mine?.released;
      const state = await locks?.query();
      return state?.held?.some(({ name }) => name === lockName(sessionId)) ?? false;
    },
  };
}
