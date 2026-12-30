/**
 * Display-only path shortening for the settings panels and tool card headers.
 * Nothing reads these strings back: authorization and API calls always use the full path.
 */

/** The home folder a path lies in. */
export const HOME_FOLDER = /^(?:\/(?:Users|home)\/[^/]+|\/root(?=\/|$)|[A-Za-z]:[\\/][Uu]sers[\\/][^\\/]+)/;

/** A path with a macOS, Linux or Windows home folder shown as `~`, as pi's TUI shows it. */
export function shortenPath(path: string): string {
  return path.replace(HOME_FOLDER, "~");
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
