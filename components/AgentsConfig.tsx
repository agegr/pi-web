"use client";

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { PluginsResponse, ProjectTrustStatus, SkillsResponse, SubagentProfilesResponse, SubagentSettingsResponse, SubagentToolsResponse } from "@/lib/api-types";
import { sendAgentCommand } from "@/lib/agent-client";
import { displayPathWithin, shortenPath } from "@/lib/display-path";
import type { ModelsData } from "@/lib/models-cache";
import { THINKING_LEVELS } from "@/lib/thinking-levels";
import {
  editableProfile,
  extensionToolGranted,
  extensionToolOptions,
  pluginExtensionOptions,
  profileKey,
  profileModelBase,
  toggleExtensionTool,
  unrepresentedExtensionSelectors,
  withSortedTools,
  type EditableProfile,
  type ExtensionOption,
  type ExtensionToolOption,
  type SessionToolEntry,
} from "./agents-config-helpers";
import { isSubagentProfileOverridden } from "@/lib/subagent-profile-precedence";
import type { SubagentProfile, SubagentScope, SubagentWritableScope } from "@/lib/subagents";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSaveTarget,
  ConfigScopeTag,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
  ConfigStatusDot,
  ConfigSwitch,
} from "./SettingsUi";
import { ModelSelector } from "./ModelSelector";
import { projectTrustReloadKey } from "./settings-ui-helpers";
import { sameSettingsDraft } from "@/lib/settings-draft";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";

const TOOL_OPTIONS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const THINKING_OPTIONS = ["", ...THINKING_LEVELS] as const;

type EditorMode = "view" | "edit" | "create";

const EMPTY_PROFILE: EditableProfile = {
  name: "custom-agent",
  displayName: "Custom agent",
  description: "",
  systemPrompt: "",
  tools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
  extensionTools: [],
  loadSkills: false,
  loadExtensions: false,
  codemode: "off",
  mcp: "off",
  promptMode: "append",
  inheritContext: false,
  runInBackground: false,
  enabled: true,
};

const inputStyle: CSSProperties = {
  width: "100%",
  minWidth: 0,
  height: 34,
  padding: "0 9px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 12,
  outline: "none",
};

const disabledInputStyle: CSSProperties = {
  background: "var(--bg-panel)",
  color: "var(--text-dim)",
  cursor: "default",
};

function duplicateProfileName(name: string, profiles: readonly SubagentProfile[]): string {
  const existing = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  const base = `${name}-copy`;
  let candidate = base;
  let suffix = 2;
  while (existing.has(candidate.toLowerCase())) candidate = `${base}-${suffix++}`;
  return candidate;
}

function isWritableScope(scope: SubagentScope): scope is SubagentWritableScope {
  return scope === "global" || scope === "project";
}

/**
 * A built-in has no file to edit, so its fields stay read-only, but its switch is
 * live: the server records the name in `agents/settings.json` instead of writing a
 * copy of the profile to disk.
 */
function isTogglableScope(scope: SubagentScope): boolean {
  return isWritableScope(scope) || scope === "builtin";
}

function displayProfilePath(profile: SubagentProfile, cwd: string): string | null {
  if (!profile.filePath) return null;
  return profile.scope === "project" || profile.scope === "workspace"
    ? displayPathWithin(profile.filePath, cwd)
    : shortenPath(profile.filePath);
}

function Toggle({ checked, disabled, label, title, onChange }: { checked: boolean; disabled: boolean; label: string; title?: string; onChange: (checked: boolean) => void }) {
  return (
    <label title={title} style={{ display: "flex", alignItems: "center", gap: 7, color: disabled ? "var(--text-dim)" : "var(--text-muted)", fontSize: 12, cursor: disabled ? "default" : "pointer" }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}

export function AgentsConfig({
  cwd,
  sessionId = null,
  onClose,
  onReloaded,
  embedded = false,
  trust,
  onDirtyChange,
}: {
  cwd: string;
  sessionId?: string | null;
  onClose: () => void;
  onReloaded?: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the model list again. */
  trust?: ProjectTrustStatus | null;
  /** Reports whether closing Settings, or opening another profile, would discard the draft. */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const isMobile = useIsMobile();
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<SubagentProfile[]>([]);
  const [modelOptions, setModelOptions] = useState<ModelsData["modelList"]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [skillOptions, setSkillOptions] = useState<{ name: string; description?: string }[]>([]);
  const [extensionOptions, setExtensionOptions] = useState<ExtensionOption[]>([]);
  const [serverToolOptions, setServerToolOptions] = useState<ExtensionToolOption[]>([]);
  const [sessionToolOptions, setSessionToolOptions] = useState<ExtensionToolOption[]>([]);
  const [resourcesLoading, setResourcesLoading] = useState(true);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => getLastSettingsSelection("agents", cwd));
  const [draft, setDraft] = useState<EditableProfile>(EMPTY_PROFILE);
  /** The create form's first draft: an untouched New profile closes without a prompt. */
  const [createdDraft, setCreatedDraft] = useState<EditableProfile>(EMPTY_PROFILE);
  const [mode, setMode] = useState<EditorMode>("view");
  const [targetScope, setTargetScope] = useState<SubagentWritableScope>("global");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [builtInEnabled, setBuiltInEnabled] = useState(false);
  const [maxConcurrent, setMaxConcurrent] = useState(10);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [reloading, setReloading] = useState(false);

  const selected = useMemo(
    () => profiles.find((profile) => profileKey(profile) === selectedKey) ?? null,
    [profiles, selectedKey],
  );
  const modelSelectorOptions = useMemo(() => modelOptions.map((model) => ({
    provider: model.provider,
    providerName: model.providerName,
    modelId: model.id,
    name: model.name,
  })), [modelOptions]);

  /**
   * The draft as the file holds it: the list's profile, or the create form's
   * first value. A read-only built-in is never a change. Changing every field
   * back to its loaded value makes the panel clean again; the tools are an
   * allow-list, so a tool switched off and on again (now last) is no change.
   */
  const savedDraft = mode === "create" ? createdDraft : selected ? editableProfile(selected) : null;
  const dirty = !loading && mode !== "view" && savedDraft !== null
    && !sameSettingsDraft(withSortedTools(draft), withSortedTools(savedDraft));
  const confirmDiscardDraft = () => !dirty || window.confirm(t("settings.discardChanges"));

  const loadProfiles = useCallback(async (preferredKey?: string) => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(`/api/subagents/profiles?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
      const data = await readJsonOrThrow<Partial<SubagentProfilesResponse>>(response);
      const next = data.profiles ?? [];
      setProfiles(next);
      const rememberedKey = preferredKey ?? getLastSettingsSelection("agents", cwd);
      const chosen = next.find((profile) => profileKey(profile) === rememberedKey)
        ?? next.find((profile) => profile.scope === "project")
        ?? next.find((profile) => profile.scope === "global")
        ?? next[0]
        ?? null;
      setSelectedKey(chosen ? profileKey(chosen) : null);
      if (chosen) {
        setDraft(editableProfile(chosen));
        setMode(isWritableScope(chosen.scope) ? "edit" : "view");
        if (isWritableScope(chosen.scope)) setTargetScope(chosen.scope);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  useEffect(() => {
    const controller = new AbortController();
    setSettingsLoading(true);
    setSettingsError(null);
    void (async () => {
      try {
        const response = await fetch("/api/subagents/settings", {
          cache: "no-store",
          signal: controller.signal,
        });
        const data = await readJsonOrThrow<Partial<SubagentSettingsResponse>>(response);
        if (typeof data.enabled !== "boolean") throw new Error(`HTTP ${response.status}`);
        setBuiltInEnabled(data.enabled);
        if (typeof data.maxConcurrent === "number") setMaxConcurrent(data.maxConcurrent);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setSettingsError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setSettingsLoading(false);
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (selectedKey) setLastSettingsSelection("agents", selectedKey, cwd);
  }, [cwd, selectedKey]);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  // The model list follows the folder's trust: GET /api/models leaves out an
  // untrusted project's extensions, which can register providers. Trust can
  // change while this section stays mounted (hidden) in Settings, by trusting
  // from Settings › MCP; a new decision loads the list again in place, keeping
  // any profile draft.
  const trustKey = projectTrustReloadKey(trust);
  useEffect(() => {
    const controller = new AbortController();
    setModelsLoading(true);
    setModelsError(null);
    void (async () => {
      try {
        const response = await fetch(`/api/models?cwd=${encodeURIComponent(cwd)}`, { signal: controller.signal });
        const data = await readJsonOrThrow<Partial<ModelsData>>(response);
        setModelOptions(data.modelList ?? []);
        setModelsError(data.modelError ?? null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setModelsError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setModelsLoading(false);
      }
    })();
    return () => controller.abort();
  }, [cwd, trustKey]);

  useEffect(() => {
    const controller = new AbortController();
    setResourcesLoading(true);
    setOptionsError(null);
    void (async () => {
      try {
        const [skillsResponse, pluginsResponse, toolsResponse] = await Promise.all([
          fetch(`/api/skills?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store", signal: controller.signal }),
          fetch(`/api/plugins?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store", signal: controller.signal }),
          fetch(`/api/subagents/tools?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store", signal: controller.signal }),
        ]);
        const skillsData = await readJsonOrThrow<Partial<SkillsResponse>>(skillsResponse);
        const pluginsData = await readJsonOrThrow<Partial<PluginsResponse>>(pluginsResponse);
        const toolsData = await readJsonOrThrow<Partial<SubagentToolsResponse>>(toolsResponse);
        setSkillOptions((skillsData.skills ?? []).map((skill) => ({ name: skill.name, description: skill.description })));
        setExtensionOptions(pluginExtensionOptions({
          packages: pluginsData.packages ?? [],
          standaloneExtensions: pluginsData.standaloneExtensions ?? [],
        }));
        setServerToolOptions(extensionToolOptions(toolsData.tools ?? []));
      } catch (cause) {
        if (controller.signal.aborted) return;
        setOptionsError(errorMessage(cause));
      } finally {
        if (!controller.signal.aborted) setResourcesLoading(false);
      }
    })();
    return () => controller.abort();
  }, [cwd, trustKey]);

  useEffect(() => {
    setSessionToolOptions([]);
    if (!sessionId) return;
    const controller = new AbortController();
    void sendAgentCommand<SessionToolEntry[]>(sessionId, { type: "get_tools" }, { signal: controller.signal })
      .then((tools) => {
        if (!controller.signal.aborted) setSessionToolOptions(extensionToolOptions(tools ?? []));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSessionToolOptions([]);
      });
    return () => controller.abort();
  }, [cwd, sessionId]);

  const selectProfile = (profile: SubagentProfile) => {
    if (!confirmDiscardDraft()) return;
    setSelectedKey(profileKey(profile));
    setDraft(editableProfile(profile));
    setMode(isWritableScope(profile.scope) ? "edit" : "view");
    if (isWritableScope(profile.scope)) setTargetScope(profile.scope);
    setError(null);
  };

  const beginCreate = () => {
    if (!confirmDiscardDraft()) return;
    let name = "custom-agent";
    let suffix = 2;
    while (profiles.some((profile) => profile.name === name)) name = `custom-agent-${suffix++}`;
    const created = { ...EMPTY_PROFILE, name, displayName: name };
    setSelectedKey(null);
    setDraft(created);
    setCreatedDraft(created);
    setMode("create");
    setTargetScope("global");
    setError(null);
  };

  const beginDuplicate = () => {
    if (!selected || !confirmDiscardDraft()) return;
    const name = duplicateProfileName(selected.name, profiles);
    const duplicated = {
      ...editableProfile(selected),
      name,
      displayName: t("agents.copyName", { name: selected.displayName }),
    };
    setSelectedKey(null);
    setDraft(duplicated);
    setCreatedDraft(duplicated);
    setMode("create");
    setTargetScope(isWritableScope(selected.scope) ? selected.scope : "global");
    setError(null);
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    setSavedOk(false);
    try {
      const response = await fetch("/api/subagents/profiles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          scope: targetScope,
          // `null` tells the server the named list is cleared to its "all" mode.
          profile: {
            ...draft,
            skills: draft.skills === undefined ? null : draft.skills,
            extensions: draft.extensions === undefined ? null : draft.extensions,
          },
        }),
      });
      const data = await readJsonOrThrow<{ profile?: SubagentProfile }>(response);
      if (!data.profile) throw new Error(`HTTP ${response.status}`);
      await loadProfiles(profileKey(data.profile));
      setSavedOk(true);
      setTimeout(() => setSavedOk(false), 2000);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected || !isWritableScope(selected.scope)) return;
    if (!window.confirm(t("agents.deleteConfirm", { name: selected.displayName }))) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/subagents/profiles", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: selected.scope, name: selected.name }),
      });
      await readJsonOrThrow(response);
      await loadProfiles();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const editing = mode !== "view";
  const creating = mode === "create";
  const disabled = !editing || saving || toggling;
  const displayedScope = creating ? targetScope : selected?.scope;
  const displayedPath = creating
    ? targetScope === "global"
      ? `~/.pi/agent/agents/${draft.name || "..."}.md`
      : `./.pi/agents/${draft.name || "..."}.md`
    : selected
      ? displayProfilePath(selected, cwd) ?? t("agents.builtinPath")
      : "";
  const fullPath = creating ? displayedPath : selected?.filePath ?? displayedPath;
  const isListedModel = (reference: string) => modelOptions.some((model) => `${model.provider}/${model.id}` === reference);
  const draftModelBase = draft.model && profileModelBase(draft.model, isListedModel);
  const selectedModelAvailable = !draftModelBase || isListedModel(draftModelBase);
  const selectedModel = (() => {
    if (!draftModelBase) return null;
    const separator = draftModelBase.indexOf("/");
    return separator < 0
      ? { provider: "", modelId: draftModelBase }
      : { provider: draftModelBase.slice(0, separator), modelId: draftModelBase.slice(separator + 1) };
  })();
  const controlStyle = disabled ? { ...inputStyle, ...disabledInputStyle } : inputStyle;
  const switchDisabled = creating
    ? disabled
    : !selected || !isTogglableScope(selected.scope) || saving || toggling;
  const update = <K extends keyof EditableProfile>(key: K, value: EditableProfile[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };
  // As `buildSubagentPromptPlan()` decides: no tools, skills or extensions.
  const chatOnlyDraft = draft.tools.length === 0 && !draft.loadSkills && !draft.loadExtensions;
  const skillChoices = (() => {
    const choices = new Map<string, { name: string; description?: string }>();
    for (const skill of skillOptions) choices.set(skill.name, skill);
    for (const name of draft.skills ?? []) {
      if (!choices.has(name)) choices.set(name, { name });
    }
    return [...choices.values()];
  })();
  const extensionChoices = (() => {
    const choices = new Map<string, ExtensionOption>();
    for (const option of extensionOptions) choices.set(option.name.toLowerCase(), option);
    for (const name of draft.extensions ?? []) {
      if (!choices.has(name.toLowerCase())) choices.set(name.toLowerCase(), { name, label: name });
    }
    return [...choices.values()];
  })();
  const availableToolOptions = (() => {
    const options = new Map<string, ExtensionToolOption>();
    for (const option of [...serverToolOptions, ...sessionToolOptions]) {
      options.set(option.selector.toLowerCase(), option);
    }
    return [...options.values()].sort((left, right) =>
      left.tool.localeCompare(right.tool) || left.extension.localeCompare(right.extension));
  })();
  const rawExtensionSelectors = unrepresentedExtensionSelectors(draft.extensionTools, availableToolOptions, []);
  const toolsEnabled = draft.tools.length > 0 || draft.extensionTools.length > 0;
  const toggleToolsEnabled = (checked: boolean) => {
    if (checked) {
      if (!toolsEnabled) setDraft((current) => ({ ...current, tools: [...TOOL_OPTIONS] }));
    } else {
      setDraft((current) => ({ ...current, tools: [], extensionTools: [] }));
    }
  };
  const selectAllTools = () => {
    setDraft((current) => ({
      ...current,
      tools: [...TOOL_OPTIONS, ...current.tools.filter((tool) => tool === "powershell")],
      extensionTools: [...new Set([...current.extensionTools, ...availableToolOptions.map((option) => option.selector)])],
    }));
  };
  const deselectAllTools = () => {
    setDraft((current) => ({ ...current, tools: [], extensionTools: [] }));
  };
  const toggleSkill = (name: string, checked: boolean) => {
    const current = draft.skills === undefined ? skillChoices.map((skill) => skill.name) : draft.skills;
    const exists = current.includes(name);
    if (checked === exists) return;
    update("skills", checked ? [...current, name] : current.filter((item) => item !== name));
  };
  const selectAllSkills = () => update("skills", undefined);
  const deselectAllSkills = () => update("skills", []);
  const toggleExtensionName = (name: string, checked: boolean) => {
    const current = draft.extensions === undefined ? extensionChoices.map((option) => option.name) : draft.extensions;
    const exists = current.includes(name);
    if (checked === exists) return;
    update("extensions", checked ? [...current, name] : current.filter((item) => item !== name));
  };
  const selectAllExtensions = () => update("extensions", undefined);
  const deselectAllExtensions = () => update("extensions", []);
  const toggleToolOption = (option: ExtensionToolOption, checked: boolean) => {
    if (checked) {
      if (!draft.loadExtensions) update("loadExtensions", true);
      if (draft.extensions !== undefined) {
        const aliases = new Set(option.aliases);
        if (!draft.extensions.some((name) => aliases.has(name.toLowerCase()))) {
          update("extensions", [...draft.extensions, option.extension]);
        }
      }
    }
    update("extensionTools", toggleExtensionTool(draft.extensionTools, option, checked, availableToolOptions));
  };
  const removeSelector = (selector: string) => {
    update("extensionTools", draft.extensionTools.filter((item) => item !== selector));
  };
  const hintStyle: CSSProperties = { color: "var(--text-dim)", fontSize: 11, lineHeight: 1.4 };
  const optionListStyle: CSSProperties = {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    maxHeight: 160,
    overflow: "auto",
    padding: "8px 10px",
    border: "1px solid var(--border)",
    borderRadius: 5,
    background: "var(--bg)",
  };

  const toggleEnabled = async (enabled: boolean) => {
    if (creating) {
      update("enabled", enabled);
      return;
    }
    if (!selected || !isTogglableScope(selected.scope)) return;
    setToggling(true);
    setError(null);
    try {
      const response = await fetch("/api/subagents/profiles", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, scope: selected.scope, name: selected.name, enabled }),
      });
      const data = await readJsonOrThrow<{ profile?: SubagentProfile }>(response);
      if (!data.profile) throw new Error(`HTTP ${response.status}`);
      const saved = data.profile;
      setProfiles((current) => current.map((profile) => profileKey(profile) === profileKey(saved) ? saved : profile));
      setDraft((current) => ({ ...current, enabled: saved.enabled }));
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setToggling(false);
    }
  };

  const toggleBuiltInSubagents = async (enabled: boolean) => {
    setSettingsSaving(true);
    setSettingsError(null);
    try {
      const response = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      const data = await readJsonOrThrow<Partial<SubagentSettingsResponse>>(response);
      if (typeof data.enabled !== "boolean") throw new Error(`HTTP ${response.status}`);
      setBuiltInEnabled(data.enabled);
      setReloadNeeded(Boolean(sessionId));
    } catch (cause) {
      setSettingsError(errorMessage(cause));
    } finally {
      setSettingsSaving(false);
    }
  };

  const updateMaxConcurrent = async (value: number) => {
    setMaxConcurrent(value);
    setSettingsError(null);
    try {
      const response = await fetch("/api/subagents/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maxConcurrent: value }),
      });
      const data = await readJsonOrThrow<Partial<SubagentSettingsResponse>>(response);
      if (typeof data.maxConcurrent !== "number") throw new Error(`HTTP ${response.status}`);
      setMaxConcurrent(data.maxConcurrent);
    } catch (cause) {
      setSettingsError(errorMessage(cause));
    }
  };

  const reloadSession = async () => {
    if (!sessionId) return;
    setReloading(true);
    setSettingsError(null);
    try {
      await sendAgentCommand(sessionId, { type: "reload" });
      setReloadNeeded(false);
      onReloaded?.();
    } catch (cause) {
      setSettingsError(errorMessage(cause));
    } finally {
      setReloading(false);
    }
  };

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.agents")} subtitle={shortenPath(cwd)} closeLabel={t("agents.close")} onClose={onClose}>
      <div className="agents-feature-setting">
        <div className="agents-feature-copy">
          <strong>{t("agents.builtInTitle")}</strong>
          <span>{t("agents.builtInDescription")}</span>
          {reloadNeeded && <span role="status" className="agents-feature-reload-notice">{t("agents.reloadRequired")}</span>}
        </div>
        <div className="agents-feature-actions">
          {reloadNeeded && sessionId && (
            <ConfigButton size="small" onClick={() => void reloadSession()} disabled={reloading || settingsSaving}>
              {reloading ? t("agents.reloading") : t("agents.reloadSession")}
            </ConfigButton>
          )}
          <label className="agents-concurrency-control" title={t("agents.maxConcurrentDescription")}>
            <span>{t("agents.maxConcurrent")}</span>
            <input
              aria-label={t("agents.maxConcurrent")}
              type="number"
              min={1}
              max={32}
              value={maxConcurrent}
              disabled={settingsLoading || settingsSaving}
              onChange={(event) => setMaxConcurrent(Number(event.target.value))}
              onBlur={() => void updateMaxConcurrent(maxConcurrent)}
            />
          </label>
          <ConfigSwitch
            checked={builtInEnabled}
            disabled={settingsLoading || reloading}
            loading={settingsSaving}
            label={t("agents.builtInTitle")}
            onChange={(enabled) => void toggleBuiltInSubagents(enabled)}
          />
        </div>
      </div>
      <ConfigSplitView>
        <ConfigSidebar>
          <ConfigSidebarList>
              {loading ? (
                <div style={{ padding: 10, color: "var(--text-dim)", fontSize: 12 }}>{t("agents.loading")}</div>
              ) : (["project", "global", "workspace", "builtin"] as const).map((scope) => {
                const scopedProfiles = profiles.filter((profile) => profile.scope === scope);
                if (scopedProfiles.length === 0) return null;
                return (
                  <div key={scope} className="config-sidebar-group">
                    <ConfigSidebarGroupLabel>{t(`agents.scope.${scope}`)}</ConfigSidebarGroupLabel>
                    {scopedProfiles.map((profile) => {
                      const overridden = isSubagentProfileOverridden(profile, profiles);
                      return (
                        <ConfigSidebarItem
                          key={profileKey(profile)}
                          active={selectedKey === profileKey(profile) && !creating}
                          onClick={() => selectProfile(profile)}
                        >
                          <ConfigStatusDot active={profile.enabled} />
                          <ConfigSidebarText className={`is-grow${profile.enabled ? "" : " is-muted"}`}>{profile.displayName}</ConfigSidebarText>
                          {overridden && <span className="agents-overridden-label">{t("agents.overridden")}</span>}
                        </ConfigSidebarItem>
                      );
                    })}
                  </div>
                );
              })}
          </ConfigSidebarList>
          <ConfigListAction
                active={creating}
                onClick={beginCreate}
              >
                {t("agents.new")}
          </ConfigListAction>
        </ConfigSidebar>

        <ConfigDetail>
          <ConfigDetailStack className="is-fill">
              {!selected && !creating ? (
                <ConfigEmptyState>{t("agents.empty")}</ConfigEmptyState>
              ) : (
                <ConfigDetailStack>
                  <ConfigDetailHeader>
                    <ConfigDetailHeaderInfo>
                      {/* A new profile chooses its scope where a saved one shows it. */}
                      {creating ? (
                        <ConfigSaveTarget
                          value={targetScope}
                          label={t("config.saveTo")}
                          options={(["global", "project"] as const).map((scope) => ({
                            value: scope,
                            label: t(`agents.scope.${scope}`),
                            disabled: saving,
                          }))}
                          path={displayedPath}
                          onChange={setTargetScope}
                        />
                      ) : (
                        <>
                          {displayedScope && (
                            <ConfigScopeTag scope={displayedScope}>{t(`agents.scope.${displayedScope}`)}</ConfigScopeTag>
                          )}
                          <span title={fullPath} className="config-detail-path">
                            {displayedPath}
                          </span>
                        </>
                      )}
                    </ConfigDetailHeaderInfo>
                    <ConfigDetailActions>
                      {selected && (mode === "view" || mode === "edit") && <ConfigButton size="small" onClick={beginDuplicate} disabled={saving || toggling}>{t("agents.duplicate")}</ConfigButton>}
                      {selected && isWritableScope(selected.scope) && mode === "edit" && <ConfigButton variant="danger" size="small" onClick={() => void remove()} disabled={saving || toggling}>{t("agents.delete")}</ConfigButton>}
                      <ConfigSwitch checked={draft.enabled} disabled={switchDisabled} label={draft.enabled ? t("agents.disable") : t("agents.enable")} onChange={(checked) => void toggleEnabled(checked)} />
                    </ConfigDetailActions>
                  </ConfigDetailHeader>

                  <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1fr) minmax(0, 1fr)", gap: 12 }}>
                    <ConfigField label={t("agents.name")}>
                      {creating ? (
                        <input aria-label={t("agents.name")} value={draft.name} disabled={disabled} onChange={(event) => update("name", event.target.value)} style={inputStyle} />
                      ) : (
                        <code style={{ minHeight: 34, display: "flex", alignItems: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: "var(--text)", fontSize: 12 }}>
                          {draft.name}
                        </code>
                      )}
                    </ConfigField>
                    <ConfigField label={t("agents.displayName")}>
                      <input aria-label={t("agents.displayName")} value={draft.displayName} disabled={disabled} onChange={(event) => update("displayName", event.target.value)} style={controlStyle} />
                    </ConfigField>
                  </div>
                  <ConfigField label={t("agents.description")}>
                    <input aria-label={t("agents.description")} value={draft.description} disabled={disabled} onChange={(event) => update("description", event.target.value)} style={controlStyle} />
                  </ConfigField>
                  <ConfigField label={t("agents.prompt")}>
                    <textarea className="agents-system-prompt" aria-label={t("agents.prompt")} value={draft.systemPrompt} disabled={disabled} onChange={(event) => update("systemPrompt", event.target.value)} style={{ ...controlStyle, height: 195, minHeight: 195, maxHeight: "60vh", padding: 9, overflow: "auto", resize: disabled ? "none" : "vertical", lineHeight: 1.5 }} />
                  </ConfigField>

                  <div className="config-field">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <Toggle label={t("agents.tools")} disabled={disabled} checked={toolsEnabled} onChange={toggleToolsEnabled} />
                        <div style={{ display: "flex", gap: 6 }}>
                          <ConfigButton size="small" onClick={selectAllTools} disabled={disabled || resourcesLoading}>{t("agents.selectAll")}</ConfigButton>
                          <ConfigButton size="small" onClick={deselectAllTools} disabled={disabled}>{t("agents.deselectAll")}</ConfigButton>
                        </div>
                      </div>
                      <div style={{ ...optionListStyle, maxHeight: 220 }}>
                        {/* `powershell` gets a switch only when the profile names it, so it can be turned off. */}
                        {[...TOOL_OPTIONS, ...draft.tools.filter((tool) => tool === "powershell")].map((tool) => (
                          <Toggle key={tool} label={tool} disabled={disabled} checked={draft.tools.includes(tool)} onChange={(checked) => update("tools", checked ? [...draft.tools, tool] : draft.tools.filter((item) => item !== tool))} />
                        ))}
                        {availableToolOptions.map((option) => (
                          <Toggle
                            key={option.selector}
                            label={option.tool}
                            title={option.description ? `${option.extension}: ${option.description}` : option.extension}
                            disabled={disabled}
                            checked={extensionToolGranted(draft.extensionTools, option)}
                            onChange={(checked) => toggleToolOption(option, checked)}
                          />
                        ))}
                        {rawExtensionSelectors.map((selector) => (
                          <Toggle
                            key={selector}
                            label={selector}
                            disabled={disabled}
                            checked
                            onChange={(checked) => { if (!checked) removeSelector(selector); }}
                          />
                        ))}
                        {resourcesLoading && <span style={hintStyle}>{t("agents.resourcesLoading")}</span>}
                      </div>
                    </div>
                  </div>

                  <div className="config-field">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <Toggle label={t("agents.loadExtensions")} disabled={disabled} checked={draft.loadExtensions} onChange={(checked) => update("loadExtensions", checked)} />
                        <div style={{ display: "flex", gap: 6 }}>
                          <ConfigButton size="small" onClick={selectAllExtensions} disabled={disabled || !draft.loadExtensions || resourcesLoading}>{t("agents.selectAll")}</ConfigButton>
                          <ConfigButton size="small" onClick={deselectAllExtensions} disabled={disabled || !draft.loadExtensions}>{t("agents.deselectAll")}</ConfigButton>
                        </div>
                      </div>
                      <div style={{ ...optionListStyle, opacity: draft.loadExtensions ? 1 : 0.55 }}>
                        {extensionChoices.length === 0 ? (
                          <span style={hintStyle}>{t("agents.noExtensionsAvailable")}</span>
                        ) : extensionChoices.map((option) => (
                          <Toggle
                            key={option.name}
                            label={option.label}
                            title={option.name}
                            disabled={disabled || !draft.loadExtensions}
                            checked={draft.extensions === undefined || draft.extensions.includes(option.name)}
                            onChange={(checked) => toggleExtensionName(option.name, checked)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="config-field">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <Toggle label={t("agents.loadSkills")} disabled={disabled} checked={draft.loadSkills} onChange={(checked) => update("loadSkills", checked)} />
                        <div style={{ display: "flex", gap: 6 }}>
                          <ConfigButton size="small" onClick={selectAllSkills} disabled={disabled || !draft.loadSkills || resourcesLoading}>{t("agents.selectAll")}</ConfigButton>
                          <ConfigButton size="small" onClick={deselectAllSkills} disabled={disabled || !draft.loadSkills}>{t("agents.deselectAll")}</ConfigButton>
                        </div>
                      </div>
                      <div style={{ ...optionListStyle, opacity: draft.loadSkills ? 1 : 0.55 }}>
                        {skillChoices.length === 0 ? (
                          <span style={hintStyle}>{t("agents.noSkillsAvailable")}</span>
                        ) : skillChoices.map((skill) => (
                          <Toggle
                            key={skill.name}
                            label={skill.name}
                            title={skill.description}
                            disabled={disabled || !draft.loadSkills}
                            checked={draft.skills === undefined || draft.skills.includes(skill.name)}
                            onChange={(checked) => toggleSkill(skill.name, checked)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="config-field">
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      {/* A chat-only child cannot start with MCP on; the switch still turns it off. */}
                      <Toggle label={t("agents.mcp")} disabled={disabled || (chatOnlyDraft && draft.mcp !== "on")} checked={draft.mcp === "on"} onChange={(checked) => update("mcp", checked ? "on" : "off")} />
                      {!disabled && chatOnlyDraft ? (
                        <span style={hintStyle}>{t("agents.mcpChatOnly")}</span>
                      ) : draft.mcp === "on" && (
                        <span style={hintStyle}>{t("agents.mcpHint")}</span>
                      )}
                      {optionsError && <span style={{ ...hintStyle, color: "var(--danger)" }}>{optionsError}</span>}
                    </div>
                  </div>

                  <ConfigField label={t("agents.codemode")}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <select
                        aria-label={t("agents.codemode")}
                        value={draft.codemode ?? "off"}
                        disabled={disabled}
                        onChange={(event) => update("codemode", event.target.value as EditableProfile["codemode"])}
                        style={{ ...controlStyle, width: "auto", minWidth: 180, alignSelf: "flex-start" }}
                      >
                        <option value="inherit">{t("agents.codemode.inherit")}</option>
                        <option value="on">{t("agents.codemode.on")}</option>
                        <option value="off">{t("agents.codemode.off")}</option>
                      </select>
                      <span style={{ color: "var(--text-dim)", fontSize: 11, lineHeight: 1.4 }}>
                        {t("agents.codemodeHint")}
                      </span>
                    </div>
                  </ConfigField>

                  <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "minmax(0, 1.5fr) minmax(120px, 0.75fr) minmax(100px, 0.5fr)", gap: 12 }}>
                    <ConfigField label={t("agents.model")}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                        <ModelSelector
                          options={modelSelectorOptions}
                          value={selectedModel}
                          onChange={(provider, modelId) => update("model", `${provider}/${modelId}`)}
                          onClear={() => update("model", undefined)}
                          emptyLabel={modelsLoading ? t("agents.modelsLoading") : t("agents.inherit")}
                          selectedLabel={draft.model && !selectedModelAvailable
                            ? t("agents.modelUnavailable", { model: draft.model })
                            : draft.model !== draftModelBase ? draft.model : undefined}
                          disabled={disabled || modelsLoading || (modelOptions.length === 0 && !draft.model)}
                          ariaLabel={t("agents.model")}
                          variant="field"
                          placement="auto"
                        />
                        {modelsError && <span style={{ color: "var(--danger)", fontSize: 10 }}>{modelsError}</span>}
                      </div>
                    </ConfigField>
                    <ConfigField label={t("agents.thinking")}>
                      <select aria-label={t("agents.thinking")} value={draft.thinking ?? ""} disabled={disabled} onChange={(event) => update("thinking", (event.target.value || undefined) as EditableProfile["thinking"])} style={controlStyle}>
                        {THINKING_OPTIONS.map((value) => <option key={value || "default"} value={value}>{value || t("agents.inherit")}</option>)}
                      </select>
                    </ConfigField>
                    <ConfigField label={t("agents.maxTurns")}>
                      <input aria-label={t("agents.maxTurns")} type="number" min={1} value={draft.maxTurns ?? ""} disabled={disabled} onChange={(event) => update("maxTurns", event.target.value ? Number(event.target.value) : undefined)} style={controlStyle} />
                    </ConfigField>
                  </div>

                  <div style={{ display: "flex", flexWrap: "wrap", gap: "10px 20px" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <Toggle label={t("agents.inheritContext")} disabled={disabled} checked={draft.inheritContext} onChange={(checked) => update("inheritContext", checked)} />
                      <span style={{ ...hintStyle, maxWidth: 360 }}>{t("agents.inheritContextHint")}</span>
                    </div>
                    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      <Toggle label={t("agents.background")} disabled={disabled} checked={draft.runInBackground} onChange={(checked) => update("runInBackground", checked)} />
                      <span style={{ ...hintStyle, maxWidth: 360 }}>{t("agents.backgroundHint")}</span>
                    </div>
                  </div>
                </ConfigDetailStack>
              )}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
      <ConfigFooter status={(settingsError || error) && <span role="alert" style={{ color: "var(--danger)" }}>{settingsError || error}</span>}>
        {editing && (
          <ConfigButton
            variant="primary"
            onClick={() => void save()}
            disabled={saving || savedOk || toggling || !draft.name.trim()}
            className={savedOk ? "is-success" : undefined}
          >
            {savedOk && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="config-button-success-icon">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
            <span>{savedOk ? t("i18n.saved") : saving ? t("agents.saving") : t("agents.save")}</span>
          </ConfigButton>
        )}
      </ConfigFooter>
    </ConfigPanelShell>
  );
}
