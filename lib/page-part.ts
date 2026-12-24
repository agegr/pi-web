const RELOADED_AT_KEY = "pi-web:outdated-reload-at";
/** A part still missing this soon after the reload is missing from the new build too. */
const RELOAD_AGAIN_AFTER_MS = 30_000;
const ASK_AGAIN_MS = 2_000;
const ANSWER_TIMEOUT_MS = 8_000;
let askedByThisPage = false;

function mayReload(): boolean {
  try {
    const storage = window.sessionStorage;
    const reloadedAt = Number(storage.getItem(RELOADED_AT_KEY) ?? 0);
    if (!askedByThisPage && Date.now() - reloadedAt < RELOAD_AGAIN_AFTER_MS) return false;
    askedByThisPage = true;
    storage.setItem(RELOADED_AT_KEY, String(Date.now()));
    return true;
  } catch {
    // Without storage nothing would stop the next page from reloading as well.
    return false;
  }
}

/** Whether a reload would reach Pi Web: not while it restarts, or before a woken phone has its network. */
async function serverAnswers(): Promise<boolean> {
  // A controller and a timer: no AbortSignal.timeout on Safari 16.2.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
  try {
    // A redirect is an answer too: to Pi Web's own sign-in, or to that of a proxy in front of it.
    const response = await fetch(window.location.href, { method: "HEAD", cache: "no-store", redirect: "manual", signal: controller.signal });
    return response.ok || response.type === "opaqueredirect";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Loads a part of the page that is fetched when it is first opened (Settings, a file, the terminal).
 *
 * An update replaces the build's files, so a page opened before it has parts it can no longer fetch,
 * and the first click on one took the whole page down to Next's "This page couldn't load". The page
 * itself is what is outdated, so it is loaded anew: the address keeps the session, the draft is stored,
 * and the chat stays up until the browser leaves, which asks first when a file has unsaved edits.
 * While the server does not answer, the part is asked for again and the chat stays as it is.
 */
export async function loadPagePart<T>(load: () => Promise<T>): Promise<T> {
  let answered = false;
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "ChunkLoadError") throw error;
      if (answered) {
        if (!mayReload()) throw error;
        window.location.reload();
        return new Promise<never>(() => {});
      }
    }
    answered = await serverAnswers();
    if (!answered) await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
  }
}
