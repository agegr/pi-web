"use client";

import { type CSSProperties, type FormEvent, type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";

interface DirectoryEntry {
  name: string;
  path: string;
}

interface BrowseResponse {
  path?: string;
  parentPath?: string | null;
  directories?: DirectoryEntry[];
  drives?: DirectoryEntry[];
  error?: string;
}

interface CreateDirectoryResponse {
  success?: boolean;
  path?: string;
  error?: string;
}

const panelSurfaceStyle: CSSProperties = {
  overflow: "hidden",
  background: "var(--bg)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  boxShadow: "0 8px 32px rgba(0,0,0,0.18)",
};

const textInputStyle: CSSProperties = {
  height: 36,
  padding: "0 10px",
  border: "1px solid var(--border)",
  borderRadius: 6,
  outline: "none",
  background: "var(--bg-panel)",
  color: "var(--text)",
  fontFamily: "var(--font-mono)",
  fontSize: 12,
};

const actionButtonStyle: CSSProperties = {
  padding: "6px 16px",
  borderRadius: 6,
  fontSize: 13,
};

const primaryActionStyle: CSSProperties = {
  ...actionButtonStyle,
  border: 0,
  background: "var(--accent)",
  color: "var(--accent-contrast)",
  fontWeight: 600,
};

const secondaryActionStyle: CSSProperties = {
  ...actionButtonStyle,
  border: "1px solid var(--border)",
  background: "none",
  color: "var(--text-muted)",
};

async function loadDirectories(directory?: string): Promise<BrowseResponse> {
  const query = directory ? `?path=${encodeURIComponent(directory)}` : "";
  const response = await fetch(`/api/cwd/browse${query}`);
  const data = await readJsonOrThrow<BrowseResponse>(response);
  return data;
}

async function createDirectory(parentPath: string, name: string): Promise<string> {
  const response = await fetch("/api/cwd/browse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path: parentPath, name }),
  });
  const data = await readJsonOrThrow<CreateDirectoryResponse>(response);
  if (!data.path) throw new Error(`HTTP ${response.status}`);
  return data.path;
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M1.5 3h4l1.5 2h7.5v7.5h-13z" />
    </svg>
  );
}

function DriveIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M2 9h12" />
      <circle cx="11.5" cy="11" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

function isWindowsDriveRoot(directory: string): boolean {
  return /^[a-zA-Z]:[\\/]?$/.test(directory);
}

interface Props {
  onCancel: () => void;
  onSelect: (path: string) => void;
  initialPath?: string;
  busy?: boolean;
  error?: string | null;
}

export function DirectoryPicker({ onCancel, onSelect, initialPath, busy = false, error }: Props) {
  const { t } = useI18n();
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [currentPath, setCurrentPath] = useState("");
  const [parentDirectory, setParentDirectory] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState(initialPath ?? "");
  const [directories, setDirectories] = useState<DirectoryEntry[]>([]);
  const [drives, setDrives] = useState<DirectoryEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [directoryName, setDirectoryName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const backdropPressRef = useRef(false);
  const createBackdropPressRef = useRef(false);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusAfterBrowse = useRef<{ returnTo?: string } | null>(null);
  const mountedRef = useRef(false);
  // Each listing is numbered, and only the newest one's answer applies: an
  // earlier one answering late (dev's StrictMode opens with two) neither lists
  // over it nor ends its loading.
  const browseRef = useRef(0);
  // Counts edits of the path field. A listing that answers after the person
  // typed shows its folder but keeps their text, which Select then browses.
  const editRef = useRef(0);

  // Resolves to the listed folder's path, or null when it could not be listed
  // or a newer listing took its place.
  const navigateTo = useCallback(async (directory?: string, focus: { returnTo?: string } | null = null): Promise<string | null> => {
    const browse = ++browseRef.current;
    focusAfterBrowse.current = focus;
    // The focused row disappears while loading. Keep Escape in this dialog
    // without raising a touch keyboard by focusing the path field.
    if (focus) listRef.current?.focus({ preventScroll: true });
    const edit = editRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await loadDirectories(directory);
      if (browse !== browseRef.current) return null;
      const nextPath = data.path ?? directory ?? "/";
      setCurrentPath(nextPath);
      setParentDirectory(data.parentPath ?? null);
      if (edit === editRef.current) setPathInput(nextPath);
      setDirectories(data.directories ?? []);
      setDrives(data.drives ?? null);
      return nextPath;
    } catch (cause) {
      // An error about a path the person has since edited says nothing about theirs.
      if (browse === browseRef.current && edit === editRef.current) setLoadError(errorMessage(cause));
      return null;
    } finally {
      if (browse === browseRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setPortalTarget(document.body);
    void navigateTo(initialPath || undefined);
  }, [initialPath, navigateTo]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Select and Go are disabled while they check, which drops focus to the page,
  // where Escape stops the running agent instead of closing the picker. A
  // refusal puts focus back in the field, to retype or dismiss.
  useEffect(() => {
    if (loadError || error) pathInputRef.current?.focus();
  }, [loadError, error]);

  const handlePathSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate = pathInput.trim();
    if (candidate) void navigateTo(candidate);
  };

  const closeCreateDialog = () => {
    if (creating) return;
    setCreateOpen(false);
    setDirectoryName("");
    setCreateError(null);
  };

  // Open the new directory rather than selecting it, so "Select this folder" stays the
  // picker's only commit point and nested folders can be created the same way.
  const handleCreateDirectory = async () => {
    const name = directoryName.trim();
    if (!currentPath || !name || creating) return;

    setCreating(true);
    setCreateError(null);
    try {
      const createdPath = await createDirectory(currentPath, name);
      setCreateOpen(false);
      setDirectoryName("");
      await navigateTo(createdPath);
    } catch (cause) {
      setCreateError(errorMessage(cause));
    } finally {
      setCreating(false);
    }
  };

  // A typed path that is not the listed folder needs no Go first: Select browses
  // it, as Go does, and selects the browse route's realpath, so one folder is
  // one cwd however it was typed (case, a link, `..`, a trailing slash), like
  // pi's process.cwd(). A path that cannot be listed shows Go's error here.
  // "New directory" still waits for the list, which is where it creates.
  const typedPath = pathInput.trim();
  const hasUncommittedPath = typedPath !== currentPath;
  const canSelect = Boolean(typedPath) && !busy && !loading;
  const canCreate = Boolean(currentPath) && !hasUncommittedPath && !busy && !loading;
  const canNavigateUp = Boolean(parentDirectory) || isWindowsDriveRoot(currentPath);
  const entries = drives ?? directories;

  const focusEntry = (index: number) => {
    const row = listRef.current?.children.item(index);
    if (!(row instanceof HTMLButtonElement)) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  };

  useLayoutEffect(() => {
    // A clicked row is gone, and a pressed Go disabled: focus left on the page
    // would send Escape to the running agent instead of this dialog.
    if (document.activeElement === document.body) listRef.current?.focus({ preventScroll: true });
    if (loading) return;
    const request = focusAfterBrowse.current;
    focusAfterBrowse.current = null;
    // A late response must not take focus back from an edit or Cancel.
    if (!request || loadError || document.activeElement !== listRef.current) return;
    const index = request.returnTo ? entries.findIndex((entry) => entry.path === request.returnTo) : 0;
    if (entries.length) focusEntry(Math.max(0, index));
    else pathInputRef.current?.focus();
  }, [entries, loading, loadError]);

  const browseParent = (keyboard: boolean) => {
    if (canNavigateUp && !loading && !busy) {
      void navigateTo(parentDirectory ?? undefined, keyboard ? { returnTo: currentPath } : null);
    }
  };

  const navigateEntries = (event: KeyboardEvent<HTMLElement>, index: number) => {
    if (loading || busy || createOpen || event.defaultPrevented || event.nativeEvent.isComposing
      || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const inField = index < 0;
    if (inField && (hasUncommittedPath || !entries.length)) return;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = Math.min(index + 1, entries.length - 1); break;
      case "ArrowUp": next = inField ? entries.length - 1 : index - 1; break;
      case "Home":
      case "End":
        if (inField) return;
        next = event.key === "Home" ? 0 : entries.length - 1;
        break;
      case "ArrowLeft":
      case "ArrowRight": {
        if (inField) return;
        const forward = getComputedStyle(event.currentTarget).direction === "rtl" ? "ArrowLeft" : "ArrowRight";
        event.preventDefault();
        event.stopPropagation();
        if (event.key === forward) void navigateTo(entries[index].path, {});
        else browseParent(true);
        return;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next < 0) pathInputRef.current?.focus();
    else focusEntry(next);
  };

  const handleSelect = async () => {
    const edit = editRef.current;
    const path = hasUncommittedPath ? await navigateTo(typedPath) : currentPath;
    // Cancelled, or the path edited, while it browsed: nothing is selected.
    if (path && mountedRef.current && edit === editRef.current) onSelect(path);
  };

  // Android's Back closes what is on top, before the drawer under it.
  useBackToClose(!busy, onCancel);
  useBackToClose(createOpen && !creating, closeCreateDialog);

  if (!portalTarget) return null;

  return createPortal(
    <div
      className="directory-picker-backdrop motion-open-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t("directoryPicker.selectDirectory")}
      onPointerDown={(event) => {
        backdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // A click's target is the common ancestor of where the press started and
        // ended, so selecting text in the path input and releasing on the backdrop
        // dispatches a backdrop click. Only a press that began on the backdrop
        // dismisses the picker.
        const pressedBackdrop = backdropPressRef.current;
        backdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget && !busy) onCancel();
      }}
      onPointerCancel={() => {
        backdropPressRef.current = false;
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          if (!busy) onCancel();
        }
      }}
      style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" }}
    >
      <div className="directory-picker-panel motion-open-dialog" style={{ ...panelSurfaceStyle, position: "relative", width: 520, maxWidth: "calc(100vw - 16px)", height: "min(620px, calc(100dvh - 16px))", maxHeight: "calc(100dvh - 16px)", display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0, padding: "12px 18px", borderBottom: "1px solid var(--border)" }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ color: "var(--text)", fontWeight: 700, fontSize: 15 }}>{t("directoryPicker.selectDirectory")}</div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            title={t("i18n.close")}
            aria-label={t("i18n.close")}
            style={{ padding: "2px 6px", border: 0, background: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: busy ? "default" : "pointer", opacity: busy ? 0.5 : 1 }}
          >
            ×
          </button>
        </div>

        <form onSubmit={handlePathSubmit} style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0, padding: "10px 14px", borderBottom: "1px solid var(--border)" }}>
          <button className="directory-picker-back" type="button" onClick={(event) => browseParent(event.detail === 0)} disabled={busy || loading || !canNavigateUp} title={t("directoryPicker.goToParent")} aria-label={t("directoryPicker.goToParent")} style={{ width: 36, height: 36, padding: 0, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: canNavigateUp ? "pointer" : "default", opacity: canNavigateUp ? 1 : 0.45 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m18 15-6-6-6 6" />
            </svg>
          </button>
          <label htmlFor="directory-path" style={{ position: "absolute", width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0, 0, 0, 0)", whiteSpace: "nowrap", border: 0 }}>
            {t("directoryPicker.directoryPath")}
          </label>
          <input
            ref={pathInputRef}
            className="directory-picker-path"
            id="directory-path"
            onKeyDown={(event) => navigateEntries(event, -1)}
            type="text"
            value={pathInput}
            placeholder={t("directoryPicker.pathPlaceholder")}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              editRef.current += 1;
              setPathInput(event.target.value);
              setLoadError(null);
            }}
            style={{ ...textInputStyle, minWidth: 0, flex: 1 }}
          />
          <button
            className="directory-picker-action"
            type="submit"
            disabled={loading || !pathInput.trim()}
            title={t("directoryPicker.goToDirectory")}
            style={{ minWidth: 58, height: 36, padding: "0 12px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--bg-hover)", color: "var(--text-muted)", cursor: loading || !pathInput.trim() ? "default" : "pointer", opacity: loading || !pathInput.trim() ? 0.6 : 1 }}
          >
            {t("directoryPicker.go")}
          </button>
        </form>

        {/* Outside the scrolling list, whose folders would push it out of view. */}
        {(loadError || error) && <div role="alert" style={{ flexShrink: 0, padding: "10px 18px 0", color: "var(--danger)", fontSize: 11, overflowWrap: "anywhere" }}>{loadError ?? error}</div>}

        <div ref={listRef} tabIndex={-1} aria-busy={loading} className="directory-picker-list outline-none" style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "8px 10px" }}>
          {loading ? (
            <div role="status" style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>{t("directoryPicker.loadingDirectories")}</div>
          ) : entries.length > 0 ? (
            entries.map((entry, index) => (
              <button
                key={entry.path}
                className="directory-picker-entry focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                type="button"
                disabled={busy}
                onKeyDown={(event) => navigateEntries(event, index)}
                onClick={(event) => void navigateTo(entry.path, event.detail === 0 ? {} : null)}
                title={entry.path}
                style={{ width: "100%", minHeight: drives ? 34 : 30, display: "flex", alignItems: "center", gap: 7, padding: drives ? "6px 8px" : "5px 8px", border: 0, borderRadius: 5, background: "none", color: "var(--text-muted)", cursor: "pointer", textAlign: "start", fontFamily: "var(--font-mono)", fontSize: 11 }}
              >
                {drives ? <DriveIcon /> : <FolderIcon />}
                <span dir="auto" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{entry.name}</span>
              </button>
            ))
          ) : (
            <div role="status" style={{ padding: 8, color: "var(--text-dim)", fontSize: 11 }}>{drives ? t("directoryPicker.noDrives") : t("directoryPicker.noSubdirectories")}</div>
          )}
        </div>

        <div className="directory-picker-footer" style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, flexShrink: 0, padding: "10px 18px", borderTop: "1px solid var(--border)" }}>
          <button
            className="directory-picker-action"
            type="button"
            onClick={() => {
              setCreateOpen(true);
              setCreateError(null);
            }}
            disabled={!canCreate}
            style={{ ...secondaryActionStyle, marginRight: "auto", opacity: canCreate ? 1 : 0.6, cursor: canCreate ? "pointer" : "default" }}
          >
            {t("directoryPicker.newDirectory")}
          </button>
          <button className="directory-picker-action" type="button" onClick={onCancel} disabled={busy} style={{ ...secondaryActionStyle, cursor: busy ? "default" : "pointer" }}>{t("i18n.cancel")}</button>
          <button
            className="directory-picker-action"
            type="button"
            onClick={() => void handleSelect()}
            disabled={!canSelect}
            title={hasUncommittedPath && typedPath ? t("directoryPicker.selectTypedPath", { path: typedPath }) : t("directoryPicker.selectCurrentDirectory")}
            style={{ ...primaryActionStyle, opacity: canSelect ? 1 : 0.6, cursor: canSelect ? "pointer" : "default" }}
          >
            {busy ? t("i18n.checking") : t("directoryPicker.selectThisFolder")}
          </button>
        </div>

        {createOpen && (
          <div
            className="motion-open-backdrop"
            style={{ position: "absolute", inset: 0, zIndex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 12, background: "rgba(0,0,0,0.35)" }}
            onPointerDown={(event) => {
              createBackdropPressRef.current = event.target === event.currentTarget;
            }}
            onClick={(event) => {
              const pressedBackdrop = createBackdropPressRef.current;
              createBackdropPressRef.current = false;
              if (pressedBackdrop && event.target === event.currentTarget) closeCreateDialog();
            }}
            onPointerCancel={() => {
              createBackdropPressRef.current = false;
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape") closeCreateDialog();
            }}
          >
            <form
              className="motion-open-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={t("directoryPicker.createDirectory")}
              onSubmit={(event) => {
                event.preventDefault();
                void handleCreateDirectory();
              }}
              style={{ ...panelSurfaceStyle, width: 400, maxWidth: "100%" }}
            >
              <div style={{ padding: "12px 18px", borderBottom: "1px solid var(--border)", color: "var(--text)", fontSize: 15, fontWeight: 700 }}>
                {t("directoryPicker.createDirectory")}
              </div>
              <div style={{ padding: "12px 18px" }}>
                <label htmlFor="new-directory-name" style={{ display: "block", marginBottom: 6, color: "var(--text-muted)", fontSize: 11 }}>
                  {t("directoryPicker.directoryName")}
                </label>
                <input
                  id="new-directory-name"
                  value={directoryName}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={t("directoryPicker.directoryNamePlaceholder")}
                  onChange={(event) => {
                    setDirectoryName(event.target.value);
                    setCreateError(null);
                  }}
                  disabled={creating}
                  className="directory-picker-path"
                  style={{ ...textInputStyle, width: "100%", boxSizing: "border-box" }}
                />
                {createError && <div style={{ marginTop: 7, color: "var(--danger)", fontSize: 11, lineHeight: 1.35 }}>{createError}</div>}
                <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                  <button
                    className="directory-picker-action"
                    type="submit"
                    disabled={creating || !directoryName.trim()}
                    style={{ ...primaryActionStyle, flex: 1, opacity: creating ? 0.65 : 1, cursor: creating || !directoryName.trim() ? "default" : "pointer" }}
                  >
                    {creating ? t("directoryPicker.creating") : t("directoryPicker.create")}
                  </button>
                  <button
                    className="directory-picker-action"
                    type="button"
                    onClick={closeCreateDialog}
                    disabled={creating}
                    style={{ ...secondaryActionStyle, flex: 1, cursor: creating ? "default" : "pointer" }}
                  >
                    {t("i18n.cancel")}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>,
    portalTarget,
  );
}
