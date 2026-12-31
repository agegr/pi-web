"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useBackToClose } from "@/hooks/useBackToClose";
import { useI18n } from "@/hooks/useI18n";
import { openStackedDialog } from "@/lib/stacked-dialog";
import type { MessageKey } from "@/lib/i18n/types";
import type { RelocateBlocker, RelocationFamilyPlan, RelocationPlan } from "@/lib/session-relocate-types";

const panelStyle: CSSProperties = {
  overflow: "hidden",
  background: "var(--bg)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  boxShadow: "0 8px 32px rgba(0,0,0,0.18)",
  color: "var(--text)",
};

const buttonStyle: CSSProperties = {
  padding: "6px 16px",
  borderRadius: 6,
  fontSize: 13,
};

const BLOCKER_KEYS: Record<RelocateBlocker, MessageKey> = {
  "running": "sidebar.relocateBlockedRunning",
  "unsaved": "sidebar.relocateBlockedUnsaved",
  "target-missing": "sidebar.relocateBlockedTargetMissing",
  "target-conflict": "sidebar.relocateBlockedTargetConflict",
  "outside-project": "sidebar.relocateBlockedUnmapped",
  "target-overlap": "sidebar.relocateBlockedTargetOverlap",
  "referencing-running": "sidebar.relocateBlockedReferencingRunning",
  "not-root": "sidebar.relocateBlockedNotRoot",
  "same-cwd": "sidebar.relocateBlockedSameCwd",
  "source-missing": "sidebar.relocateBlockedSourceMissing",
};

function familyStatusText(family: RelocationFamilyPlan, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  if (family.status === "ready") return "";
  if (family.status === "noop") return t("sidebar.relocateBlockedSameCwd");
  return family.blockers.map((blocker) => t(BLOCKER_KEYS[blocker])).join(" · ");
}

export function RelocateSessionsDialog({
  plan,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  plan: RelocationPlan;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (rootSessionIds: string[], includeNote: boolean) => void;
}) {
  const { t } = useI18n();
  const isProject = Boolean(plan.sourceProjectKey);
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(plan.families.filter((family) => family.defaultSelected).map((family) => family.rootSessionId)),
  );
  const [includeNote, setIncludeNote] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const busyRef = useRef(busy);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    busyRef.current = busy;
    onCancelRef.current = onCancel;
  }, [busy, onCancel]);
  useEffect(() => {
    setSelected(new Set(plan.families.filter((family) => family.defaultSelected).map((family) => family.rootSessionId)));
  }, [plan]);
  useEffect(() => openStackedDialog(document, dialogRef.current, () => {
    if (!busyRef.current) onCancelRef.current();
  }), []);
  useBackToClose(!busy, onCancel);

  const ready = plan.families.filter((family) => family.status === "ready");
  const allReadySelected = ready.length > 0 && ready.every((family) => selected.has(family.rootSessionId));
  const toggle = (rootId: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(rootId)) next.delete(rootId);
      else next.add(rootId);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((current) => {
      if (allReadySelected) {
        const next = new Set(current);
        for (const family of ready) next.delete(family.rootSessionId);
        return next;
      }
      const next = new Set(current);
      for (const family of ready) next.add(family.rootSessionId);
      return next;
    });
  };
  const selectedIds = ready.filter((family) => selected.has(family.rootSessionId)).map((family) => family.rootSessionId);

  return (
    <div
      role="presentation"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onCancel();
      }}
      style={{ position: "fixed", inset: 0, zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="relocate-title"
        tabIndex={-1}
        className="motion-open-dialog"
        style={{ ...panelStyle, width: 600, maxWidth: "calc(100vw - 16px)", maxHeight: "calc(100dvh - 16px)", display: "flex", flexDirection: "column" }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 18px", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
          <div id="relocate-title" style={{ fontWeight: 700, fontSize: 15 }}>
            {t(isProject ? "sidebar.relocateTitleProject" : "sidebar.relocateTitleSession")}
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label={t("i18n.close")}
            title={t("i18n.close")}
            style={{ padding: "2px 6px", border: 0, background: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: busy ? "default" : "pointer", opacity: busy ? 0.5 : 1 }}
          >
            ×
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: "12px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "grid", gridTemplateColumns: "auto minmax(0, 1fr)", gap: "6px 12px", fontSize: 12 }}>
            {plan.sourceRoot && (
              <>
                <span style={{ color: "var(--text-dim)" }}>{t("sidebar.relocateSource")}</span>
                <code style={{ fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>{plan.sourceRoot}</code>
              </>
            )}
            <span style={{ color: "var(--text-dim)" }}>{t("sidebar.relocateTarget")}</span>
            <code style={{ fontFamily: "var(--font-mono)", overflowWrap: "anywhere" }}>{plan.targetCwd}</code>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 600 }}>{t("sidebar.relocateSessions")}</div>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-muted)", cursor: ready.length > 0 ? "pointer" : "default" }}>
              <input type="checkbox" checked={allReadySelected} onChange={toggleAll} disabled={ready.length === 0 || busy} />
              {t("sidebar.relocateSelectAll")}
            </label>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {plan.families.map((family) => {
              const canSelect = family.status === "ready";
              const checked = selected.has(family.rootSessionId);
              const statusText = familyStatusText(family, t);
              return (
                <label
                  key={family.rootSessionId}
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 8,
                    padding: "8px 10px",
                    border: "1px solid var(--border)",
                    borderRadius: 6,
                    background: "var(--bg-panel)",
                    opacity: canSelect ? 1 : 0.65,
                    cursor: canSelect && !busy ? "pointer" : "default",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={canSelect && checked}
                    disabled={!canSelect || busy}
                    onChange={() => canSelect && toggle(family.rootSessionId)}
                    style={{ marginTop: 2 }}
                    aria-label={family.title ?? family.rootSessionId}
                  />
                  <span style={{ minWidth: 0, flex: 1, display: "flex", flexDirection: "column", gap: 3, fontSize: 12 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                      <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
                        {family.title ?? family.rootSessionId}
                      </span>
                      {statusText && <span style={{ color: "var(--text-dim)", fontSize: 11, marginLeft: "auto", flexShrink: 0 }}>{statusText}</span>}
                    </span>
                    <code style={{ fontFamily: "var(--font-mono)", fontSize: 11, color: "var(--text-muted)", overflowWrap: "anywhere" }}>
                      {family.oldCwd} → {family.newCwd ?? t("sidebar.relocateUnmappedTarget")}
                    </code>
                    {family.members.length > 1 && (
                      <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
                        {t("sidebar.relocateMembers", { count: family.members.length - 1 })}
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </div>

          <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12, cursor: busy ? "default" : "pointer" }}>
            <input
              type="checkbox"
              checked={includeNote}
              disabled={busy}
              onChange={(event) => setIncludeNote(event.target.checked)}
              style={{ marginTop: 2 }}
            />
            <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>{t("sidebar.relocateNote")}</span>
              <span style={{ color: "var(--text-dim)", fontSize: 11 }}>{t("sidebar.relocateNoteHint")}</span>
            </span>
          </label>
        </div>

        {error && (
          <div role="alert" style={{ padding: "8px 18px", color: "var(--danger)", fontSize: 12, overflowWrap: "anywhere", flexShrink: 0 }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: "12px 18px", borderTop: "1px solid var(--border)", flexShrink: 0 }}>
          <button type="button" onClick={onCancel} disabled={busy} style={{ ...buttonStyle, border: "1px solid var(--border)", background: "none", color: "var(--text-muted)", cursor: busy ? "default" : "pointer" }}>
            {t("sidebar.cancel")}
          </button>
          <button
            type="button"
            onClick={() => onConfirm(selectedIds, includeNote)}
            disabled={busy || selectedIds.length === 0}
            aria-busy={busy || undefined}
            style={{ ...buttonStyle, border: 0, background: "var(--accent)", color: "var(--accent-contrast)", fontWeight: 600, cursor: busy || selectedIds.length === 0 ? "default" : "pointer", opacity: busy || selectedIds.length === 0 ? 0.6 : 1 }}
          >
            {busy ? t("sidebar.relocating") : t("sidebar.relocateConfirm", { count: selectedIds.length })}
          </button>
        </div>
      </div>
    </div>
  );
}
