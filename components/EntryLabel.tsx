"use client";

import { useI18n } from "@/hooks/useI18n";

/** The mark of pi's entry labels: the transcript, the minimap and the branch navigator draw it before a label. */
export function EntryLabelIcon({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z" />
    </svg>
  );
}

/** The labels on a message, above it on the side it sits on. */
export function EntryLabelMark({ labels, align }: { labels: readonly string[]; align: "start" | "end" }) {
  const { t } = useI18n();
  return (
    <div
      data-entry-label=""
      style={{ display: "flex", flexWrap: "wrap", gap: 4, justifyContent: align === "end" ? "flex-end" : "flex-start", margin: "0 0 4px", minWidth: 0 }}
    >
      {labels.map((label, index) => (
        <span
          key={index}
          title={t("chat.entryLabel", { label })}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            maxWidth: "100%",
            padding: "1px 8px",
            border: "1px solid color-mix(in srgb, var(--accent) 45%, transparent)",
            borderRadius: 999,
            background: "color-mix(in srgb, var(--accent) 10%, transparent)",
            color: "var(--accent)",
            fontSize: "calc(11px + var(--chat-font-size-offset, 0px))",
            lineHeight: 1.6,
          }}
        >
          <EntryLabelIcon size={11} />
          <span dir="auto" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{label}</span>
        </span>
      ))}
    </div>
  );
}
