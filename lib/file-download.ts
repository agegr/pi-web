/**
 * Download a same-origin file without exposing the request to a download
 * manager that would re-request the URL without the page's cookies. First ask
 * the auth gate for a short-lived signed URL scoped to this single download:
 * the browser then navigates to that http(s) URL, so a download manager
 * extension can take it over and its desktop app can fetch the file with the
 * token alone. Where the gate has no such endpoint (other deployments), fetch
 * in-page and hand the browser a Blob URL the manager never sees instead. A
 * redirect is refused rather than saved, so a login page never lands on disk
 * under the file's name.
 */
export async function downloadFileInPage(url: string, filename?: string): Promise<void> {
  const signedUrl = await requestSignedDownloadUrl(url);
  if (signedUrl) {
    const link = document.createElement("a");
    link.href = signedUrl;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    return;
  }
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  if (res.redirected) {
    // A file endpoint answers directly; a redirect means an auth gate or error page took over.
    throw new Error("download failed: redirected");
  }
  const objectUrl = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename || fileNameFromUrl(url);
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser time to take the Blob URL before revoking it.
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

const DOWNLOAD_TOKEN_ENDPOINT = "/__auth/download-token";

async function requestSignedDownloadUrl(url: string): Promise<string | null> {
  let target: URL;
  try {
    target = new URL(url, window.location.href);
  } catch {
    return null;
  }
  if (target.origin !== window.location.origin) return null;
  try {
    const res = await fetch(
      `${DOWNLOAD_TOKEN_ENDPOINT}?uri=${encodeURIComponent(target.pathname + target.search)}`,
      { credentials: "same-origin", headers: { Accept: "application/json" } },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { url?: unknown } | null;
    const signed = data?.url;
    return typeof signed === "string" && signed.startsWith("/") && !signed.startsWith("//")
      ? signed
      : null;
  } catch {
    return null;
  }
}

function fileNameFromUrl(url: string): string {
  try {
    const last = new URL(url, window.location.href).pathname.split("/").filter(Boolean).pop();
    return last ? decodeURIComponent(last) : "download";
  } catch {
    return "download";
  }
}

/** Whether `href` points at this origin's file API download endpoint. */
export function isFileDownloadHref(href: string | undefined): href is string {
  if (!href) return false;
  try {
    const url = new URL(href, window.location.href);
    return url.origin === window.location.origin
      && url.pathname.startsWith("/api/files/")
      && url.searchParams.get("type") === "download";
  } catch {
    return false;
  }
}

interface DownloadClickEvent {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  preventDefault(): void;
}

/**
 * A plain primary click downloads in the page; modifiers keep the anchor's
 * normal behavior (new tab, save link, ...).
 */
export function handleDownloadLinkClick(event: DownloadClickEvent, url: string, filename?: string): void {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  void downloadFileInPage(url, filename).catch((error) => {
    console.error("file download failed", error);
  });
}
