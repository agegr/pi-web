import { base64DecodedBytes } from "./image-content";
import { MAX_TOOL_RESULT_IMAGE_BYTES, TOOL_RESULT_IMAGE_MIMES } from "./tool-result-images";
import type { AgentMessage, ImageContent, TextContent } from "./types";

/**
 * The images of a run's messages on the event stream.
 *
 * pi announces a message with its images inline. A page that had just uploaded several MB of
 * screenshots got them all back before the reply's first word, and every image a tool read went
 * to a folded card, only to load again by URL once the run's end read the file. A page that asks
 * (`?deferImages=1`) gets each image's type (and an upload's size, which `userMessageKey()` matches
 * its own bubble by) and loads it as a history read has it do. That URL needs the entry id, which
 * pi knows only after the message: `user_message_entry` or `tool_result_entry` brings it right behind.
 */

function mapImages(message: AgentMessage, map: (block: ImageContent, index: number) => ImageContent): AgentMessage {
  if ((message.role !== "user" && message.role !== "toolResult") || !Array.isArray(message.content)) return message;
  let changed = false;
  const content = message.content.map((block, index): TextContent | ImageContent => {
    const next = block.type === "image" ? map(block, index) : block;
    changed ||= next !== block;
    return next;
  });
  return changed ? { ...message, content } : message;
}

/** Server: the message without the data of the images the entry image routes can serve; the same object when it has none. */
export function withoutImageData(message: AgentMessage): AgentMessage {
  return mapImages(message, (block) => {
    if (!("data" in block) || typeof block.data !== "string" || !TOOL_RESULT_IMAGE_MIMES.has(block.mimeType)) return block;
    const bytes = base64DecodedBytes(block.data);
    if (bytes === 0 || bytes > MAX_TOOL_RESULT_IMAGE_BYTES) return block;
    return {
      type: "image",
      source: { type: "url", media_type: block.mimeType, ...(message.role === "user" ? { uploadBytes: bytes } : {}) },
    };
  });
}

/** Client: the images left out above get the URL a history read gives them; the same object when there is none. */
export function withImageUrls(message: AgentMessage, sessionId: string, entryId: string): AgentMessage {
  const route = message.role === "user" ? "user-image" : "tool-result-image";
  return mapImages(message, (block, index) => {
    if (!("source" in block) || block.source.type !== "url" || block.source.url) return block;
    const url = `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryId)}/${route}?blockIndex=${index}`;
    return { ...block, source: { ...block.source, url } };
  });
}
