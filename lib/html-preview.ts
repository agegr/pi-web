// The HTML preview's folder grants. The viewer frames an HTML file from
// `/api/html-preview/<token>/<path>`, so the page's relative CSS, scripts,
// modules, fetches and images resolve as they do opened from disk. The frame
// is sandboxed into an opaque origin: its requests arrive cross-site and
// without Pi Web's cookie, so the token in the path is what authorizes them.
//
// A token grants reading one folder: the deepest allowed root holding the
// HTML file, so `../` up to the project works. Dot entries below it stay out
// (`.env`, `.git`, `.ssh`), apart from the dot folders the HTML file itself is
// in. Grants live in memory: a server restart or 30 idle minutes ends them,
// and the viewer asks for a new one when it loads the page again.
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { injectSandboxedHtmlPolyfill } from "./html-sandbox-polyfill";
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

/** The deepest allowed root holding the (canonical) file, canonical too. */
export function htmlPreviewRoot(realFile: string, allowedRoots: Set<string>): string | null {
  let best: string | null = null;
  for (const realRoot of resolveRealRoots(allowedRoots)) {
    if (!isPathWithinRoots(realFile, new Set([realRoot]))) continue;
    if (best === null || realRoot.length > best.length) best = realRoot;
  }
  return best;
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
 * The dot folders on the way to the HTML file are covered (a report written
 * to `.pi/out/` loads its own `style.css`); any other dot segment is not, and
 * `.git` never is.
 */
function isHiddenBelowRoot(segments: string[], entrySegments: string[]): boolean {
  let shared = 0;
  while (
    shared < segments.length
    && shared < entrySegments.length
    && sameSegment(segments[shared], entrySegments[shared])
  ) shared++;
  return segments.some((segment, index) =>
    segment.toLowerCase() === ".git" || (index >= shared && segment.startsWith(".")),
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

/**
 * The page's bytes with the storage shim added, everything else as stored. The
 * shim is ASCII and lands between ASCII tags, so working on the bytes as
 * latin1 keeps any ASCII-compatible encoding (UTF-8, GBK, Shift_JIS) intact.
 * UTF-16 has no ASCII tags to find and goes out untouched.
 */
export function withHtmlPreviewPolyfill(bytes: Buffer): Buffer {
  if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0xff && bytes[1] === 0xfe)) return bytes;
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const html = bytes.subarray(bom).toString("latin1");
  const injected = injectSandboxedHtmlPolyfill(html);
  if (injected === html) return bytes;
  return Buffer.concat([bytes.subarray(0, bom), Buffer.from(injected, "latin1")]);
}
