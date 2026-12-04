import type { Translate } from "./i18n/types";
import type { NoticeType } from "./notice-queue";
import type { SessionReferenceTarget } from "./session-reference-target";
import { errorMessage } from "./errors";
import { formatImageBytes } from "./model-image-limits";
import {
  collectDroppedItems,
  dropMentionText,
  MAX_UPLOAD_TOTAL_BYTES,
  splitDroppedItems,
  summarizeNames,
  uploadFiles,
  uploadTotalBytes,
  type DroppedItem,
} from "./file-upload-client";

// Images attach to the prompt. Other files and folders go through the file
// explorer's upload into the working directory, never replacing a file
// already there, and come back as @mentions (a folder as `@folder/`). The
// composer's attach button takes the same path, for phones that cannot drop files.

/** The parts of the composer a drop writes to. */
export interface ChatDropComposer {
  insertText: (text: string) => void;
  addSessionReference: (reference: SessionReferenceTarget) => void;
  addImages: (files: File[]) => void;
}

/** Where a drop on the chat goes: the chat's folder, its composer and its notices. */
export interface ChatDropTarget {
  /** The session's folder, or the new session's; none yet asks for one. */
  cwd: string | null | undefined;
  /** Read when the drop lands: the composer may mount after the target is built. */
  composerRef: { readonly current: ChatDropComposer | null } | undefined;
  addNotice: (notice: { type: NoticeType; message: string }) => void;
  t: Translate;
  onFilesUploaded?: () => void;
  /**
   * The session these files belong to. When it works on another machine, the
   * server writes them there, and the paths named back are remote ones.
   */
  sessionId?: string | null;
  /** The file API's upload; passed in by tests. */
  upload?: typeof uploadFiles;
}

/** Uploads dropped files and folders into the chat's folder and mentions what is there. */
export async function uploadDroppedItems(dropped: DroppedItem[], target: ChatDropTarget): Promise<void> {
  const { cwd, composerRef, addNotice, t, onFilesUploaded, sessionId, upload = uploadFiles } = target;
  if (!cwd) {
    addNotice({ type: "warning", message: t("chat.dropNeedsCwd") });
    return;
  }
  const names = (list: string[]) => summarizeNames(list, (count) => t("files.moreNames", { count }));
  try {
    const { items, empty, failed } = await collectDroppedItems(dropped);
    if (failed.length > 0) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: names(failed.map((item) => `${item.name}: ${item.error}`)) }) });
    }
    if (empty.length > 0) addNotice({ type: "warning", message: t("files.folderEmpty", { names: empty.join(", ") }) });
    if (items.length === 0) return;
    const total = uploadTotalBytes(items);
    if (total > MAX_UPLOAD_TOTAL_BYTES) {
      addNotice({ type: "error", message: t("files.uploadTooLarge", { size: formatImageBytes(total), limit: formatImageBytes(MAX_UPLOAD_TOTAL_BYTES) }) });
      return;
    }
    const { status, data } = await upload(cwd, items, "skip", undefined, sessionId);
    if (status !== 200 && status !== 207) throw new Error(data.error ?? `HTTP ${status}`);
    const uploaded = data.uploaded ?? [];
    const skipped = data.skipped ?? [];
    // Files that went to the machine this session works on have no @ mention
    // here: an @ name is a file of this folder. They are written out where the
    // session's own tools look, so the agent can read them without asking.
    const remote = data.remote;
    const mentions = remote
      ? [...uploaded, ...skipped].map((path) => `${remote.directory}/${path}`).join(" ")
      : dropMentionText(items, [...uploaded, ...skipped]);
    if (mentions) {
      composerRef?.current?.insertText(remote
        ? t("chat.dropRemotePaths", { endpoint: remote.endpoint, paths: mentions })
        : mentions);
    }
    if (uploaded.length > 0) {
      addNotice({
        type: "success",
        message: remote
          ? t("chat.dropUploadedRemote", { count: uploaded.length, endpoint: remote.endpoint })
          : t("chat.dropUploaded", { count: uploaded.length }),
      });
      onFilesUploaded?.();
    }
    if (skipped.length > 0) {
      addNotice({ type: "warning", message: t("chat.dropAlreadyExists", { names: names(skipped) }) });
    }
    const errors = data.errors ?? [];
    if (errors.length > 0) {
      addNotice({ type: "error", message: t("chat.dropFailed", { message: names(errors.map((failure) => `${failure.name}: ${failure.error}`)) }) });
    }
  } catch (uploadError) {
    addNotice({ type: "error", message: t("chat.dropFailed", { message: errorMessage(uploadError) }) });
  }
}

/** A drop on the chat: a session row, an explorer row's mention, or files and folders. */
export function dropIntoChat(
  items: DroppedItem[],
  target: ChatDropTarget,
  session?: SessionReferenceTarget,
  mention?: string,
): void {
  const composer = target.composerRef?.current;
  // A dragged session row quotes it: it joins the composer as a chip and its
  // token is written when the message is sent (#1716).
  if (session) {
    composer?.addSessionReference(session);
    return;
  }
  // A dragged explorer row: its @ mention, as the row's Mention button inserts it.
  if (mention) {
    composer?.insertText(mention);
    return;
  }
  const { images, uploads } = splitDroppedItems(items);
  if (images.length > 0) composer?.addImages(images);
  if (uploads.length > 0) void uploadDroppedItems(uploads, target);
}

/** Files picked with the composer's attach button, dropped on the chat. */
export function attachFilesToChat(files: File[], target: ChatDropTarget): void {
  dropIntoChat(files.map((file) => ({ kind: "file", file })), target);
}
