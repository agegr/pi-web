/**
 * Download a same-origin file from page code instead of navigating an anchor to
 * it. A download manager that takes over the browser's downloads re-requests
 * the URL on its own, without the page's cookies, so an auth gate answers with
 * its login page and the manager saves that HTML as the file. Fetching here
 * keeps the request in the page's origin (cookies included), and the browser
 * then saves a Blob URL the manager never sees. A redirect is refused rather
 * than saved, so a login page never lands on disk under the file's name.
 */
export async function downloadFileInPage(url: string, filename?: string): Promise<void> {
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
