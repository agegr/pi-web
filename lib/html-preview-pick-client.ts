// The viewer's side of picking an element in the HTML preview. The page's
// frame runs `HTML_PREVIEW_PICK_SCRIPT` (lib/html-preview-pick.ts) and talks to
// the viewer with these messages; a pick becomes the same `@file:start-end`
// mention the Source view's line selection inserts. Kept free of server
// imports: the viewer bundles it.
import { getRelativeFilePath, normalizeFilePathSlashes } from "./file-paths";
import { HTML_PREVIEW_PATH_PREFIX } from "./html-preview-sandbox";

/** Viewer → frame: answer with `PICK_READY` when the page can pick. */
export const PICK_HELLO = "pi-web/pick-hello";
/** Frame → viewer: the page carries the picker. */
export const PICK_READY = "pi-web/pick-ready";
/** Viewer → frame: `{ on }` turns picking on or off. */
export const PICK_SET = "pi-web/pick";
/** Frame → viewer: `{ lines, page, keep }` for a pick. */
export const PICK_DONE = "pi-web/picked";
/** Frame → viewer: Escape inside the page. */
export const PICK_CANCEL = "pi-web/pick-cancel";

/** The `start-end` (or `start`) a tagged element carries, as numbers. */
export function parsePickedLines(value: unknown): { startLine: number; endLine: number } | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{1,9})(?:-(\d{1,9}))?$/.exec(value);
  if (!match) return null;
  const startLine = Number(match[1]);
  const endLine = match[2] === undefined ? startLine : Number(match[2]);
  if (startLine < 1 || endLine < startLine) return null;
  return { startLine, endLine };
}

function urlSegments(pathname: string): string[] | null {
  try {
    return pathname.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
}

/**
 * The file a pick was made in, for the mention: the page the frame shows now,
 * which a link inside the preview may have changed from the file the viewer
 * opened. Both URLs live under one token, so the page sits at the same
 * relative place from the opened file's folder as from its URL's folder.
 * Null when the page is not under the opened file's token, or is not a name
 * the frame could show a page from: the frame says which page it is, so a
 * hostile page could otherwise name `.env`, or break out of the mention with
 * a quote or a line break and put its own words in the composer.
 */
export function pickedPagePath(entryFile: string, entryUrl: string, pagePathname: unknown): string | null {
  if (typeof pagePathname !== "string") return null;
  const tokenEnd = entryUrl.indexOf("/", HTML_PREVIEW_PATH_PREFIX.length);
  if (!entryUrl.startsWith(HTML_PREVIEW_PATH_PREFIX) || tokenEnd < 0) return null;
  const prefix = entryUrl.slice(0, tokenEnd + 1);
  if (!pagePathname.startsWith(prefix)) return null;
  const entry = urlSegments(entryUrl.slice(prefix.length));
  const page = urlSegments(pagePathname.slice(prefix.length));
  if (!entry || !page || page.some((segment) => !segment || segment === "." || segment === ".." || /[\0-\x1f\x7f"]/.test(segment))) return null;
  if (!/\.html?$/i.test(page[page.length - 1])) return null;
  const entryDir = entry.slice(0, -1);
  let shared = 0;
  while (shared < entryDir.length && shared < page.length - 1 && entryDir[shared] === page[shared]) shared++;
  const fileDir = normalizeFilePathSlashes(entryFile).split("/").slice(0, -1);
  const ups = entryDir.length - shared;
  if (ups > fileDir.length - 1) return null;
  return [...fileDir.slice(0, fileDir.length - ups), ...page.slice(shared)].join("/");
}

/** The picked page's path as the mention names it. */
export function pickedMentionPath(entryFile: string, entryUrl: string, pagePathname: unknown, cwd?: string): string | null {
  const page = pickedPagePath(entryFile, entryUrl, pagePathname);
  return page === null ? null : getRelativeFilePath(page, cwd);
}
