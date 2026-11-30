/**
 * Display-only path shortening for the settings panels. Nothing reads these
 * strings back: authorization and API calls always use the full path.
 */

/** A path with a macOS or Linux home folder shown as `~`. */
export function shortenPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

/**
 * A path inside `root` as it is written from there (`src/x.ts`), else `null`.
 * A literal `/` prefix match, so a path that is not under `root` is left to the
 * caller as written: no `~`, no separator guessing.
 */
export function relativeToRoot(path: string, root: string | undefined): string | null {
  const base = root?.replace(/\/+$/, "");
  if (!base || !path.startsWith(`${base}/`)) return null;
  // `/repo/app/` is the root itself and `/repo/app//x` is `x`: neither may read
  // as an empty name or as `/x` at the top of the disk.
  return path.slice(base.length).replace(/^\/+/, "") || null;
}

/**
 * A path inside `root` as `./relative`, anything else as `shortenPath()`.
 * Only a whole leading folder counts, so `/repo-other/x` is not inside `/repo`.
 */
export function displayPathWithin(path: string, root: string): string {
  const base = root.replace(/[/\\]+$/, "");
  if (base && (path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}\\`))) {
    return `./${path.slice(base.length).replace(/^[/\\]/, "")}`;
  }
  return shortenPath(path);
}
