import { base64DecodedBytes } from "./image-content";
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

// An image's part of the key: its type and size. A prompt's own bubble holds the
// image inline, while a history read defers it to a URL (`uploadBytes`), so the
// key cannot compare the data; within one prompt's text, the type and the byte
// count tell its images apart. Comparing base64 strings of several MiB, or
// hashing them, would cost the send that much.
function imageSignature(block: unknown): string {
  if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") return "";
  const source = (block as { source?: unknown }).source;
  if (source && typeof source === "object") {
    const src = source as { type?: unknown; media_type?: unknown; data?: unknown; url?: unknown; uploadBytes?: unknown };
    const mime = typeof src.media_type === "string" ? src.media_type : "";
    if (src.type === "url" && typeof src.uploadBytes === "number") return `image:${mime}:${src.uploadBytes}`;
    if (typeof src.data === "string") return `image:${mime}:${base64DecodedBytes(src.data)}`;
    return `url:${mime}:${typeof src.url === "string" ? src.url : ""}`;
  }
  const flat = block as { data?: unknown; mimeType?: unknown };
  return `image:${typeof flat.mimeType === "string" ? flat.mimeType : ""}:${typeof flat.data === "string" ? base64DecodedBytes(flat.data) : 0}`;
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
