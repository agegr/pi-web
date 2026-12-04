import type { ImageContent } from "./types";

/** An image's base64 data and MIME type, when it carries them inline (either shape). */
export function inlineImageData(image: ImageContent): { data: string; mimeType: string } | null {
  if ("source" in image) {
    const { source } = image;
    return source.type === "base64" && typeof source.data === "string" && typeof source.media_type === "string"
      ? { data: source.data, mimeType: source.media_type }
      : null;
  }
  return typeof image.data === "string" && typeof image.mimeType === "string"
    ? { data: image.data, mimeType: image.mimeType }
    : null;
}

/** The `src` an `<img>` shows the image from: its inline data as a data URL, or its URL. */
export function imageSrc(image: ImageContent): string {
  if ("source" in image && image.source.type === "url") return image.source.url ?? "";
  const inline = inlineImageData(image);
  return inline ? `data:${inline.mimeType};base64,${inline.data}` : "";
}
