import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import type { AgentMessage } from "@/lib/types";

function extractMessageText(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      block && typeof block === "object"
        && (block as { type?: string }).type === "text"
        && typeof (block as { text?: unknown }).text === "string"
        ? (block as { text: string }).text
        : "")
    .filter(Boolean)
    .join("\n");
}

// Prompt recovery and React key reconciliation both compare live blocks with history.
// Hash an inline block once, even when several reads reconcile the same prompt.
const uploadKeys = new WeakMap<object, string>();
function uploadSignature(block: object, mime: string, data: string): string {
  const cached = uploadKeys.get(block);
  if (cached) return cached;
  const key = `upload:${mime}:${bytesToHex(sha256(new TextEncoder().encode(data)))}`;
  uploadKeys.set(block, key);
  return key;
}

function imageSignature(block: unknown): string {
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") return "";
  const source = (block as { source?: unknown }).source;
  if (source && typeof source === "object") {
    const src = source as { type?: unknown; media_type?: unknown; data?: unknown; url?: unknown; uploadDigest?: string };
    const mime = typeof src.media_type === "string" ? src.media_type : "";
    if (src.type === "url" && src.uploadDigest) return `upload:${mime}:${src.uploadDigest}`;
    if (typeof src.data === "string") return uploadSignature(block, mime, src.data);
    return `url:${mime}:${typeof src.url === "string" ? src.url : ""}`;
  }
  const flat = block as { data?: unknown; mimeType?: unknown };
  return uploadSignature(block, typeof flat.mimeType === "string" ? flat.mimeType : "", typeof flat.data === "string" ? flat.data : "");
}

export function userMessageKey(message: Partial<AgentMessage>): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return JSON.stringify({ text: content, images: [] });
  if (!Array.isArray(content)) return JSON.stringify({ text: "", images: [] });
  return JSON.stringify({
    text: extractMessageText(message),
    images: content.map(imageSignature).filter(Boolean),
  });
}
