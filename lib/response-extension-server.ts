// Server-only reader for static response extension declarations that sit beside a Web
// Card's module. Kept apart from lib/response-extension.ts so the client never pulls in
// Node's fs module.

import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import {
  parseResponseExtensions,
  RESPONSE_EXTENSION_MAX_DEFINITIONS,
  type ResponseExtension,
} from "./response-extension";
import type { WebCard } from "./web-plugins";

export const RESPONSE_EXTENSION_SIDECAR_SUFFIX = ".responses.json";
export const RESPONSE_EXTENSION_MAX_BYTES = 16 * 1024;

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

function readCardResponseExtensions(card: WebCard): ResponseExtension[] {
  if (!card || typeof card !== "object") return [];
  if (typeof card.root !== "string" || typeof card.entry !== "string" || typeof card.tool !== "string") return [];
  if (!isAbsolute(card.root) || !isAbsolute(card.entry)) return [];
  if (!isWithin(card.root, card.entry)) return [];

  const sidecarPath = `${card.entry}${RESPONSE_EXTENSION_SIDECAR_SUFFIX}`;
  if (!isWithin(card.root, sidecarPath)) return [];

  let realRoot: string;
  let realEntry: string;
  let realSidecar: string;
  try {
    realRoot = realpathSync(card.root);
    realEntry = realpathSync(card.entry);
    realSidecar = realpathSync(sidecarPath);
  } catch {
    return [];
  }
  if (!isWithin(realRoot, realEntry) || !isWithin(realRoot, realSidecar)) return [];

  try {
    if (!statSync(realEntry).isFile()) return [];
    const stats = statSync(realSidecar);
    if (!stats.isFile() || stats.size > RESPONSE_EXTENSION_MAX_BYTES) return [];
    const buffer = readFileSync(realSidecar);
    if (buffer.byteLength > RESPONSE_EXTENSION_MAX_BYTES) return [];
    const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
    return parseResponseExtensions(parsed, card.tool);
  } catch {
    return [];
  }
}

/**
 * Read the static response declarations next to the given Web Card modules. Each card
 * may have `<entry>.responses.json` inside its real extension root: a regular file of at
 * most 16 KiB with one manifest. A missing, unreadable or invalid sidecar contributes
 * nothing. Duplicate types are rejected on every side declaring them, and more than four
 * declarations in all returns none. Results are sorted by type.
 */
export function readResponseExtensions(
  cards: ReadonlyMap<string, WebCard> | readonly WebCard[],
): ResponseExtension[] {
  const list: readonly WebCard[] = Array.isArray(cards)
    ? cards
    : Array.from((cards as ReadonlyMap<string, WebCard>).values());
  const found: ResponseExtension[] = [];
  for (const card of list) {
    found.push(...readCardResponseExtensions(card));
  }
  if (found.length === 0) return [];

  const counts = new Map<string, number>();
  for (const extension of found) counts.set(extension.type, (counts.get(extension.type) ?? 0) + 1);
  const unique = found.filter((extension) => counts.get(extension.type) === 1);
  if (unique.length > RESPONSE_EXTENSION_MAX_DEFINITIONS) return [];
  unique.sort((left, right) => left.type < right.type ? -1 : left.type > right.type ? 1 : 0);
  return unique;
}
