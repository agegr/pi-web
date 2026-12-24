/**
 * Where the login page may send the browser after a successful sign-in: the
 * same-origin location named by its `next` query, or `/`.
 *
 * A leading `/` alone does not prove the target is local: the URL parser reads
 * `/\evil.example` and `/<TAB>/evil.example` as `//evil.example`, another host.
 * Resolve against the page origin and require that the origin is unchanged.
 */
export function safeLoginDestination(next: string | null, origin: string): string {
  if (!next?.startsWith("/")) return "/";
  try {
    const url = new URL(next, origin);
    return url.origin === origin ? url.href : "/";
  } catch {
    return "/";
  }
}

/**
 * The `code` of Pi Web's own 401 (`proxy.ts`): this browser's sign-in is
 * missing or no longer valid. A proxy in front of Pi Web can answer 401 too,
 * without it, and must never send the page to a login page it may not have.
 */
export const SIGNED_OUT_CODE = "signed_out";

/** Whether `response` is Pi Web's own signed-out answer; reads a copy of the body. */
export async function isSignedOutResponse(response: Response): Promise<boolean> {
  if (response.status !== 401) return false;
  const body = await response.clone().json().catch(() => null) as { code?: unknown } | null;
  return body?.code === SIGNED_OUT_CODE;
}

/** The login page, which comes back to this page once signed in. */
export function loginUrlFor(location: { pathname: string; search: string }): string {
  return `/login?next=${encodeURIComponent(`${location.pathname}${location.search}`)}`;
}
