// The HTML preview's folder grants. The viewer frames an HTML file from
// `/api/html-preview/<token>/<path>`, so the page's relative CSS, scripts,
// modules, fetches and images resolve as they do opened from disk. The frame
// is sandboxed into an opaque origin: its requests arrive cross-site and
// without Pi Web's cookie, so the token in the path is what authorizes them.
//
// A token grants reading one folder: the deepest allowed root holding the
// HTML file, so `../` up to the project works. A root holding the home folder
// (a session in `~` or `/`) would hand the page every file there, so such a
// page gets only its own folder, or no grant when that holds home too. Dot
// entries below the root stay out (`.env`, `.git`, `.ssh`), apart from the
// page's own folder when it sits in a dot folder. Grants live in memory: a server restart or 30 idle minutes ends them,
// and the viewer asks for a new one when it loads the page again.
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { parse } from "parse5";
import { injectSandboxedHtmlPolyfill } from "./html-sandbox-polyfill";
import { HTML_PREVIEW_PICK_SCRIPT, tagHtmlSourceLines } from "./html-preview-pick";
import { HTML_PREVIEW_PATH_PREFIX } from "./html-preview-sandbox";
import { hasWindowsStreamSegment, isPathWithinRoots, resolveRealRoots } from "./path-security";

const GRANT_IDLE_MS = 30 * 60_000;
const MAX_GRANTS = 200;

export interface HtmlPreviewGrant {
  token: string;
  /** Canonical folder the token may read. */
  root: string;
  /** Canonical folder of the HTML file the grant was made for. */
  entryDir: string;
  expiresAt: number;
}

declare global {
  // Survives Next.js hot reload, like the other per-process registries.
  var __piHtmlPreviewGrants: Map<string, HtmlPreviewGrant> | undefined;
}

function grants(): Map<string, HtmlPreviewGrant> {
  globalThis.__piHtmlPreviewGrants ??= new Map();
  return globalThis.__piHtmlPreviewGrants;
}

// Map order is the eviction order: a grant used again moves to the end.
function touch(grant: HtmlPreviewGrant, now: number): void {
  grant.expiresAt = now + GRANT_IDLE_MS;
  const map = grants();
  map.delete(grant.token);
  map.set(grant.token, grant);
}

/** The token for reading `root` on behalf of an HTML file in `entryDir`. */
export function grantHtmlPreview(root: string, entryDir: string, now = Date.now()): string {
  const map = grants();
  for (const [token, grant] of map) {
    if (grant.expiresAt <= now) map.delete(token);
  }
  for (const grant of map.values()) {
    if (grant.root === root && grant.entryDir === entryDir) {
      touch(grant, now);
      return grant.token;
    }
  }
  while (map.size >= MAX_GRANTS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  const grant: HtmlPreviewGrant = {
    token: crypto.randomBytes(24).toString("base64url"),
    root,
    entryDir,
    expiresAt: now + GRANT_IDLE_MS,
  };
  map.set(grant.token, grant);
  return grant.token;
}

export function lookupHtmlPreview(token: string, now = Date.now()): HtmlPreviewGrant | null {
  const grant = grants().get(token);
  if (!grant) return null;
  if (grant.expiresAt <= now) {
    grants().delete(token);
    return null;
  }
  touch(grant, now);
  return grant;
}

/** With another password: a token is a way in of its own. Open previews ask for a new one when their file changes or the page loads again. */
export function endHtmlPreviews(): void {
  grants().clear();
}

function realHome(): string | null {
  try {
    return fs.realpathSync(os.homedir());
  } catch {
    return null;
  }
}

/**
 * The deepest allowed root holding the (canonical) file, canonical too. A root
 * holding the home folder gives way to the file's own folder, and to no grant
 * when that holds home too.
 */
export function htmlPreviewRoot(realFile: string, allowedRoots: Set<string>, home = realHome()): string | null {
  let best: string | null = null;
  for (const realRoot of resolveRealRoots(allowedRoots)) {
    if (!isPathWithinRoots(realFile, new Set([realRoot]))) continue;
    if (best === null || realRoot.length > best.length) best = realRoot;
  }
  const holdsHome = (folder: string) => home !== null && isPathWithinRoots(home, new Set([folder]));
  if (best === null || !holdsHome(best)) return best;
  const own = path.dirname(realFile);
  return holdsHome(own) ? null : own;
}

function relativeSegments(root: string, target: string): string[] {
  const relative = path.relative(root, target);
  return relative ? relative.split(path.sep) : [];
}

function sameSegment(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Whether a path below the root names a dot entry the grant does not cover.
 * Inside the HTML file's own folder, the dot folders on the way to it are
 * covered (a report written to `.pi/out/` loads its own `style.css`); outside
 * it they are not (`.pi/mcp.json` beside it, `~/.pi/agent/auth.json` above a
 * package's docs page), any other dot segment never is, and `.git` never is.
 */
function isHiddenBelowRoot(segments: string[], entrySegments: string[]): boolean {
  let shared = 0;
  while (
    shared < segments.length
    && shared < entrySegments.length
    && sameSegment(segments[shared], entrySegments[shared])
  ) shared++;
  const inEntryDir = shared === entrySegments.length;
  return segments.some((segment, index) =>
    segment.toLowerCase() === ".git" || (segment.startsWith(".") && !(inEntryDir && index < shared)),
  );
}

/**
 * The canonical file a preview request names, or null when the grant does not
 * cover it: a `..`, an empty or separator-bearing segment, a dot entry, or a
 * link that leads out of the root.
 */
export function resolveHtmlPreviewFile(grant: HtmlPreviewGrant, segments: string[]): string | null {
  if (segments.length === 0) return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || /[\\/\0]/.test(segment)) return null;
  }
  const lexical = path.join(grant.root, ...segments);
  if (hasWindowsStreamSegment(lexical)) return null;
  const entrySegments = relativeSegments(grant.root, grant.entryDir);
  if (isHiddenBelowRoot(segments, entrySegments)) return null;
  let real: string;
  try {
    real = fs.realpathSync(lexical);
  } catch {
    return null;
  }
  if (!isPathWithinRoots(real, new Set([grant.root]))) return null;
  if (isHiddenBelowRoot(relativeSegments(grant.root, real), entrySegments)) return null;
  return real;
}

/** The preview URL of a file inside a grant's root. */
export function htmlPreviewUrl(token: string, root: string, realFile: string): string {
  const segments = relativeSegments(root, realFile).map(encodeURIComponent);
  return `${HTML_PREVIEW_PATH_PREFIX}${token}/${segments.join("/")}`;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

interface HeadNode {
  tagName?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: HeadNode[];
}

/**
 * The encoding a page's `<meta>` declares, as the header has to spell it. A
 * browser obeys the header to the letter but reads a `<meta>` by other rules:
 * one that says UTF-16 means UTF-8 (the tag was just read as ASCII), and
 * `x-user-defined` means windows-1252. parse5 finds the tag, so one in a
 * comment or a script, or a description that mentions `charset=`, is none.
 */
function declaredCharset(head: string): string | null {
  const visit = (node: HeadNode): string | null => {
    if (node.tagName === "meta") {
      const attribute = (name: string) => node.attrs?.find((attr) => attr.name === name)?.value;
      const label = (attribute("charset")
        ?? (attribute("http-equiv")?.trim().toLowerCase() === "content-type"
          ? /charset\s*=\s*["']?\s*([^\s;"']+)/i.exec(attribute("content") ?? "")?.[1]
          : undefined))?.trim();
      if (label && /^[A-Za-z0-9._:-]+$/.test(label)) return headerCharset(label);
    }
    for (const child of node.childNodes ?? []) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return visit(parse(head) as unknown as HeadNode);
}

function headerCharset(label: string): string {
  if (label.toLowerCase() === "x-user-defined") return "windows-1252";
  try {
    return new TextDecoder(label).encoding.startsWith("utf-16") ? "utf-8" : label;
  } catch {
    // Not an encoding Node knows; the browser may (iso-8859-16).
    return label;
  }
}

/**
 * The charset the page's answer names, read from the file as stored. The shim
 * (about 3 KB) goes in ahead of a `<meta charset>`, past the 1,024 bytes a
 * browser prescans for it, and an unlabelled UTF-8 page would be read in the
 * locale's legacy encoding, which a `srcDoc` string never was. So the header
 * carries the page's own label, else UTF-8 when the bytes are valid UTF-8, else
 * none. A BOM wins over the header, so a page with one needs none.
 */
export function htmlPreviewCharset(bytes: Buffer): string | null {
  if ((bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    || (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) return null;
  const declared = declaredCharset(bytes.subarray(0, 1024).toString("latin1"));
  if (declared) return declared;
  try {
    UTF8.decode(bytes);
    return "utf-8";
  } catch {
    return null;
  }
}

/**
 * The page's bytes as the preview serves them: each start tag carries the
 * element's source lines, and the storage shim and the element picker go in
 * ahead of the page's scripts (lib/html-preview-pick.ts). Both are ASCII and
 * land between ASCII tags, so working on the bytes as latin1 keeps any
 * ASCII-compatible encoding (UTF-8, GBK, Shift_JIS) intact; line numbers count
 * line breaks, which those encodings share. UTF-16 has no ASCII tags to find
 * and goes out untouched.
 */
export function htmlPreviewPage(bytes: Buffer): Buffer {
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) return bytes;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const html = bytes.subarray(bom).toString("latin1");
  const page = injectSandboxedHtmlPolyfill(tagHtmlSourceLines(html), HTML_PREVIEW_PICK_SCRIPT);
  if (page === html) return bytes;
  return Buffer.concat([bytes.subarray(0, bom), Buffer.from(page, "latin1")]);
}
