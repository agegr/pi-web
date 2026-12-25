"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { PlanReviewSummary } from "@/lib/agent-events";
import { MarkdownBody } from "./MarkdownBody";

interface Props {
  sessionId: string;
  review: PlanReviewSummary;
}

type OpenReviewData = {
  open: true;
  id: string;
  url: string;
  openedAt: number;
  plan: string;
  planRevision: number | null;
  planPath?: string;
  versionInfo?: { version: number; totalVersions?: number };
  previousPlan?: string | null;
};

type PlanReviewResponse =
  | { success: true; data: OpenReviewData | { open: false } }
  | { success?: false; error?: string; code?: string; planRevision?: number };

const POLL_MS = 2000;

/**
 * The open Plannotator plan review inside the right panel: the plan as Markdown, with
 * approve (optionally with notes) and deny (with required feedback). Everything is read
 * and decided through pi-web's own route, which talks to the plugin's local review server,
 * so it works from another device without the browser reaching that server's port.
 */
export function PlanReviewPanel({ sessionId, review }: Props) {
  const { t } = useI18n();
  const [data, setData] = useState<OpenReviewData | null>(null);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const revisionRef = useRef<number | null | undefined>(undefined);
  const requestSeqRef = useRef(0);
  const updatedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyReviewData = useCallback((next: OpenReviewData) => {
    const previous = revisionRef.current;
    revisionRef.current = next.planRevision;
    setData(next);
    setClosed(false);
    if (previous !== undefined && previous !== next.planRevision) {
      setUpdated(true);
      if (updatedTimerRef.current) clearTimeout(updatedTimerRef.current);
      updatedTimerRef.current = setTimeout(() => setUpdated(false), 6000);
    }
  }, []);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sessionId)}/plan-review`, { cache: "no-store" });
      const body = (await res.json().catch(() => null)) as PlanReviewResponse | null;
      if (seq !== requestSeqRef.current) return;
      if (!res.ok || !body || body.success !== true) {
        const message = body && "error" in body && typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
        setError(message);
        return;
      }
      if (!body.data.open) {
        setClosed(true);
        setData(null);
        setError(null);
        return;
      }
      setError(null);
      applyReviewData(body.data);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [applyReviewData, sessionId]);

  useEffect(() => {
    revisionRef.current = undefined;
    setData(null);
    setClosed(false);
    setError(null);
    setUpdated(false);
    setFeedback("");
    setBusy(false);
    setSubmitted(false);
    setSubmitError(null);
    load();
    const timer = setInterval(() => {
      if (document.hidden) return;
      void load();
    }, POLL_MS);
    return () => {
      clearInterval(timer);
      requestSeqRef.current += 1;
      if (updatedTimerRef.current) clearTimeout(updatedTimerRef.current);
    };
  }, [load, review.id]);

  const submit = useCallback(async (decision: "approve" | "deny") => {
    if (!data || busy) return;
    const trimmed = feedback.trim();
    if (decision === "deny" && !trimmed) {
      setSubmitError(t("plan.feedbackRequired"));
      return;
    }
    setBusy(true);
    setSubmitError(null);
    try {
      const res = await fetch(`/api/agent/${encodeURIComponent(sessionId)}/plan-review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          ...(trimmed ? { feedback: trimmed } : {}),
          ...(data.planRevision !== null ? { planRevision: data.planRevision } : {}),
        }),
      });
      const body = (await res.json().catch(() => null)) as { success?: boolean; error?: string; code?: string } | null;
      if (!res.ok || body?.success !== true) {
        const message = body?.error || `HTTP ${res.status}`;
        if (res.status === 409 && body?.code === "plan_revised") {
          setSubmitError(t("plan.revised"));
          void load();
        } else if (res.status === 409 && body?.code === "session_mismatch") {
          setSubmitError(t("plan.reviewReplaced"));
          void load();
        } else if (res.status === 409) {
          setSubmitError(t("plan.reviewClosed"));
          void load();
        } else {
          setSubmitError(message);
        }
        setBusy(false);
        return;
      }
      // The plugin has the decision: keep the controls disabled until the review's
      // closed event removes this tab (or polling sees it gone).
      setSubmitted(true);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }, [busy, data, feedback, load, sessionId, t]);

  const plan = data?.plan ?? null;
  const controlsDisabled = busy || submitted || !data;
  const denyDisabled = controlsDisabled || !feedback.trim();

  return (
    <div
      role="region"
      aria-label={t("plan.reviewTab")}
      style={{ height: "100%", display: "flex", flexDirection: "column", minHeight: 0, background: "var(--bg)" }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          padding: "8px 12px",
          borderBottom: "1px solid var(--border)",
          background: "var(--bg-panel)",
          fontSize: 12,
          color: "var(--text-muted)",
        }}
      >
        {data?.versionInfo !== undefined && (
          <span>{t("plan.version", { version: data.versionInfo.version })}</span>
        )}
        {updated && (
          <span role="status" style={{ color: "var(--accent)" }}>{t("plan.updated")}</span>
        )}
        <span style={{ flex: 1 }} />
        <a
          href={review.url}
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: "var(--accent)", textDecoration: "underline", whiteSpace: "nowrap" }}
        >
          {t("plan.openInPlannotator")}
        </a>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 16px" }}>
        {error && (
          <div role="alert" style={{ marginBottom: 10, color: "var(--danger)", fontSize: 12, overflowWrap: "anywhere" }}>
            {t("plan.loadFailed")} {error}
          </div>
        )}
        {closed && !plan && (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>{t("plan.closed")}</div>
        )}
        {!plan && !closed && !error && (
          <div style={{ color: "var(--text-muted)", fontSize: 13 }}>{t("plan.loading")}</div>
        )}
        {plan && (
          <div className="plan-review-markdown" style={{ minWidth: 0 }}>
            <MarkdownBody>{plan}</MarkdownBody>
          </div>
        )}
      </div>

      <div
        style={{
          borderTop: "1px solid var(--border)",
          background: "var(--bg-panel)",
          padding: "10px 12px",
          display: "flex",
          flexDirection: "column",
          gap: 8,
          flexShrink: 0,
        }}
      >
        {data?.planPath && (
          <div style={{ fontSize: 11, color: "var(--text-dim)", overflowWrap: "anywhere", fontFamily: "var(--font-mono)" }}>
            {data.planPath}
          </div>
        )}
        {submitted ? (
          <div role="status" style={{ fontSize: 13, color: "var(--text-muted)" }}>{t("plan.submitted")}</div>
        ) : (
          <>
            <textarea
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              placeholder={t("plan.feedbackPlaceholder")}
              aria-label={t("plan.feedbackLabel")}
              disabled={busy || !data}
              rows={3}
              style={{
                width: "100%",
                boxSizing: "border-box",
                resize: "vertical",
                minHeight: 64,
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--border)",
                background: "var(--bg)",
                color: "var(--text)",
                fontSize: 13,
                lineHeight: 1.5,
                fontFamily: "inherit",
                outline: "none",
              }}
            />
            {submitError && (
              <div role="alert" style={{ color: "var(--danger)", fontSize: 12, overflowWrap: "anywhere" }}>
                {submitError}
              </div>
            )}
            <div style={{ display: "flex", alignItems: "center", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              <button
                type="button"
                onClick={() => void submit("deny")}
                disabled={denyDisabled}
                title={!feedback.trim() ? t("plan.feedbackRequired") : t("plan.deny")}
                style={{
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--border)",
                  background: "var(--bg)",
                  color: "var(--text)",
                  cursor: denyDisabled ? "not-allowed" : "pointer",
                  opacity: denyDisabled ? 0.5 : 1,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {busy ? t("plan.submitting") : t("plan.deny")}
              </button>
              <button
                type="button"
                onClick={() => void submit("approve")}
                disabled={controlsDisabled}
                title={feedback.trim() ? t("plan.approveHint") : t("plan.approve")}
                style={{
                  padding: "6px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--accent)",
                  background: "var(--accent)",
                  color: "var(--accent-contrast)",
                  cursor: controlsDisabled ? "not-allowed" : "pointer",
                  opacity: controlsDisabled ? 0.5 : 1,
                  fontSize: 12,
                  fontWeight: 600,
                }}
              >
                {busy ? t("plan.submitting") : t("plan.approve")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
