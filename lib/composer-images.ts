import type { TextContent, UserMessage } from "@/lib/types";
import type { ChatDraftImage } from "@/lib/draft-store";
import { MAX_ATTACHED_IMAGES, isBase64ImageWithinLimits } from "@/lib/image-attachments";
import { inlineImageData } from "@/lib/image-content";

// Images attached in the composer: read for pi, kept in drafts, restored from a
// message being edited.

// Attached images go to pi as they are: pi resizes prompt images itself, following
// images.autoResize and the model's inputLimits.images.resize.
export interface AttachedImage {
  data: string;   // base64, no prefix
  mimeType: string;
  previewUrl: string;
}

export function readImageFile(file: Blob, mimeType: string): Promise<{ data: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",")[1] : undefined;
      if (!data) {
        reject(new Error("Failed to read image"));
        return;
      }
      resolve({ data, mimeType });
    };
    reader.onerror = reject;
    reader.onabort = reject;
    reader.readAsDataURL(file);
  });
}

export function imageToDraftImage(image: AttachedImage): ChatDraftImage {
  return { data: image.data, mimeType: image.mimeType };
}

export function draftImageToAttachedImage(image: ChatDraftImage): AttachedImage {
  return {
    ...image,
    previewUrl: `data:${image.mimeType};base64,${image.data}`,
  };
}

export function draftImagesToAttachedImages(images: ChatDraftImage[] | undefined): AttachedImage[] {
  return (images ?? [])
    .filter(isBase64ImageWithinLimits)
    .slice(0, MAX_ATTACHED_IMAGES)
    .map(draftImageToAttachedImage);
}

export function canRestoreUserMessage(
  value: string,
  attachedImageCount: number,
  pendingImageCount: number,
): boolean {
  return !value.trim() && attachedImageCount === 0 && pendingImageCount === 0;
}

export function getUserMessageText(message: UserMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((block): block is TextContent => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

export function getUserMessageDraftImages(message: UserMessage): ChatDraftImage[] {
  if (typeof message.content === "string") return [];
  return message.content.flatMap((block) => {
    if (block.type !== "image") return [];

    const image = inlineImageData(block);
    return image && isBase64ImageWithinLimits(image) ? [image] : [];
  });
}

// Only hydrate references issued by the upload route, never arbitrary URLs in history.
export function isUploadUrl(src: string): boolean {
  return /^\/api\/sessions\/[\w.-]+\/entries\/[\w.-]+\/user-image\?blockIndex=\d+$/.test(src);
}

export async function restoreHistoryUploads(message: UserMessage, signal: AbortSignal): Promise<UserMessage> {
  if (typeof message.content === "string") return message;
  const content = await Promise.all(message.content.map(async block => {
    if (block.type !== "image" || !("source" in block) || block.source.type !== "url" || typeof block.source.uploadBytes !== "number") return block;
    const { url, media_type: mime } = block.source;
    if (!url || !isUploadUrl(url) || !mime) throw new Error("Invalid image reference");
    const response = await fetch(url, { signal, mode: "same-origin", redirect: "error" });
    if (!response.ok || response.headers.get("Content-Type")?.split(";")[0] !== mime) throw new Error("Cannot restore image");
    const image = await readImageFile(await response.blob(), mime);
    if (!isBase64ImageWithinLimits(image)) throw new Error("Invalid attachment");
    return { type: "image" as const, ...image };
  }));
  return { ...message, content };
}

// Use the same data URL as a restored draft. A read that outlives the composer
// or loses its slot to a restored submission never owns a blob URL.
export async function readComposerImages(files: File[]) {
  const results = await Promise.allSettled(files.map(file => readImageFile(file, file.type)));
  const images: AttachedImage[] = [];
  const failed: string[] = [];
  results.forEach((result, index) => {
    if (result.status === "fulfilled") images.push(draftImageToAttachedImage(result.value));
    else failed.push(files[index].name);
  });
  return { images, failed };
}

/** The attach button's pick: the chat's attach handler takes any file; without one they attach as images (#1101). */
export function attachPickedFiles(
  input: Pick<HTMLInputElement, "files" | "value">,
  onAttachFiles: ((files: File[]) => void) | undefined,
  processImageFiles: (files: File[]) => void,
): void {
  const files = Array.from(input.files ?? []);
  // Clearing the value lets the same file be picked again.
  input.value = "";
  if (onAttachFiles) onAttachFiles(files);
  else processImageFiles(files);
}
