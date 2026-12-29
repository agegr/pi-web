"use client";

import { useSyncExternalStore } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { Translate } from "@/lib/i18n/types";
import type { ActivityKind, SessionActivity } from "@/lib/session-activity";
import { getActivity, subscribeActivity } from "@/lib/session-activity-store";
import type { SessionFamily } from "@/lib/session-family";
import { ProviderIcon } from "./ProviderIcon";
import { SpinnerIcon, TerminalIcon } from "./SidebarIcons";

const names = {
  openai: "OpenAI", claude: "Claude", gemini: "Gemini", deepseek: "DeepSeek", grok: "Grok",
  kimi: "Kimi", qwen: "Qwen", mistral: "Mistral", zai: "GLM", doubao: "Doubao",
  terminal: "PowerShell", bash: "Bash", python: "Python", git: "Git", node: "Node.js",
  npm: "npm", yarn: "Yarn", pnpm: "pnpm", bun: "Bun",
};

function activityLabel({ kind, count }: SessionActivity, t: Translate) {
  let detail: string;
  switch (kind) {
    case "thinking": return t("chat.thinking");
    case "ai": return t("sidebar.agentRunning");
    case "read": detail = t("i18n.readFiles"); break;
    case "edit": detail = t("files.edit"); break;
    case "search": detail = t("sidebar.searchFiles"); break;
    case "web": detail = "Web"; break;
    case "shell": detail = t("chat.shell"); break;
    case "agent": detail = t("agentSwitcher.subagent"); break;
    case "tool": detail = t("chat.runningTool"); break;
    default: detail = names[kind];
  }
  const status = count && count > 1 ? t("debug.run.tools", { count }) : t("sidebar.agentRunning");
  return `${status} · ${detail}`;
}

function ActivityIcon({ kind }: { kind: ActivityKind }) {
  switch (kind) {
    case "openai": case "deepseek": case "grok": case "qwen": case "mistral": case "zai": case "kimi":
      return <ProviderIcon id={kind === "kimi" ? "kimi-coding" : kind} size={14} />;
    case "shell": return <TerminalIcon size={14} />;
    default: {
      const size = kind === "npm" || kind === "pnpm" ? 12 : 14;
      return <svg aria-hidden="true" width={size} height={size}><use href={`/session-activity.svg#${kind}`} /></svg>;
    }
  }
}

function familyActivity(family: SessionFamily) {
  const root = getActivity(family.root.id);
  if (root) return root;
  for (const child of family.subagents) {
    const activity = getActivity(child.id);
    if (activity) return activity;
  }
}

// Only mounted running rows subscribe. The outer ring keeps turning across tool changes.
export function SessionActivityBadge({ family }: { family: SessionFamily }) {
  const { t } = useI18n();
  const activity = useSyncExternalStore(subscribeActivity, () => familyActivity(family), () => undefined);
  if (!activity) return <SpinnerIcon size={12} label={t("sidebar.agentRunning")} />;
  const label = activityLabel(activity, t);
  return (
    <span className="session-activity" title={label} role="img" aria-label={label}>
      <SpinnerIcon size={26} />
      <span key={activity.kind} className="session-activity-icon" aria-hidden="true">
        <ActivityIcon kind={activity.kind} />
      </span>
    </span>
  );
}
