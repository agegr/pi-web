import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { DefaultPackageManager, getAgentDir, type LoadExtensionsResult, type SettingsManager } from "@earendil-works/pi-coding-agent";
import { dump as stringifyYaml } from "js-yaml";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "path";
import { parseFrontmatter } from "./frontmatter";
import { parseNpmSource } from "./npm-source";
import { writePrivateFileAtomicSync } from "./atomic-file";
import { isExistingPathWithinRoots } from "./path-security";
import { getProjectTrustStatus } from "./project-trust";
import { disabledBuiltInSubagents } from "./subagent-settings";
import { PRESET_READ_ONLY } from "./tool-presets";
import type { SessionEntry, SubagentSessionStatus } from "./types";
import { isThinkingLevel } from "./thinking-levels";
import { isRecord } from "./is-record";

export const SUBAGENT_META_TYPE = "pi-web:subagent";
export const SUBAGENT_STATUS_TYPE = "pi-web:subagent-status";
export const SUBAGENT_RESULT_TYPE = "pi-web:subagent-result";
export const SUBAGENT_CONTROL_TOOL_NAMES = ["Agent", "get_subagent_result", "steer_subagent", "stop_subagent"] as const;

export type SubagentStatus = SubagentSessionStatus;
export type SubagentCodemode = "inherit" | "on" | "off";
export type SubagentMcp = "on" | "off";
export type SubagentScope = "builtin" | "global" | "workspace" | "project";
export type SubagentWritableScope = Extract<SubagentScope, "global" | "project">;

export interface SubagentProfile {
  name: string;
  displayName: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  extensionTools?: string[];
  /** Raw `ext:` deny selectors, resolved against the loaded extensions at spawn time. */
  disallowedExtensionTools?: string[];
  /** Omitted = SDK on-demand discovery; [] = explicitly no selected skills. */
  skills?: string[];
  /** Omitted = every enabled extension; [] = none. Names only, resolved like `ext:` selectors. */
  extensions?: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  /** Whether this profile enables Pi Web's codemode tool. Omitted profiles are disabled. */
  codemode?: SubagentCodemode;
  /** Whether its children connect the servers in `mcp.json`. Omitted profiles do not. */
  mcp?: SubagentMcp;
  model?: string;
  thinking?: ThinkingLevel;
  maxTurns?: number;
  inheritContext: boolean;
  runInBackground: boolean;
  promptMode: "replace" | "append";
  color?: string;
  isolation?: "worktree" | "off";
  persistSession?: boolean;
  enabled: boolean;
  scope: SubagentScope;
  filePath?: string;
}

export interface SubagentMetadata {
  version: 1;
  parentSessionId: string;
  parentSessionPath: string;
  parentToolCallId: string;
  profile: string;
  description: string;
  task: string;
  runInBackground: boolean;
  createdAt: string;
  resourceSnapshot: SubagentResourceSnapshot;
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface SubagentResourceSnapshot {
  version: 1;
  skills?: string[];
  extensions?: string[];
  appendSystemPrompt: string[];
  tools: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  codemode?: true;
  mcp?: true;
  /** Extensions load without `ext:` selectors: every tool they register is admitted (#883). */
  allExtensionTools?: true;
  exactSystemPrompt?: string;
}

export interface SubagentSessionResources {
  skills?: string[];
  extensions?: string[];
  appendSystemPrompt: string[];
  tools: string[];
  loadSkills: boolean;
  loadExtensions: boolean;
  codemode?: true;
  mcp?: true;
  allExtensionTools?: true;
  exactSystemPrompt?: string;
}

export interface SubagentResultMetadata {
  version: 1;
  status: Exclude<SubagentStatus, "starting" | "running" | "queued" | "interrupted">;
  completedAt: string;
  result?: string;
  error?: string;
  worktreeCleanupError?: string;
  /** Whether an isolated run's worktree path still existed when this entry was written (#1202). */
  worktreeExists?: boolean;
}

export interface SubagentStatusMetadata {
  version: 1;
  status: Extract<SubagentStatus, "queued" | "running">;
}

export interface SubagentRunInfo {
  sessionId: string;
  sessionPath: string;
  parentSessionId: string;
  parentToolCallId: string;
  profile: string;
  description: string;
  task: string;
  runInBackground: boolean;
  status: SubagentStatus;
  createdAt: string;
  completedAt?: string;
  result?: string;
  error?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  worktreeCleanupError?: string;
  /** Set once the run's result is recorded, as `SubagentResultMetadata.worktreeExists`. */
  worktreeExists?: boolean;
  /** Set on a run started by `resume`, which reuses the session ID of an earlier run. Not persisted. */
  resumed?: boolean;
}

const DEFAULT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
// A profile may name `powershell` explicitly; the defaults stay portable, and
// resolveShellTools() picks the platform's shell for either name at spawn.
const BUILTIN_TOOLS = new Set([...DEFAULT_TOOLS, "powershell"]);
const SUBAGENT_CONTROL_TOOLS = new Set<string>(SUBAGENT_CONTROL_TOOL_NAMES);

/**
 * Frontmatter keys the web UI owns. Everything else in a profile file belongs to
 * whichever runtime reads it (pi-subagents and friends), so a save from this app must
 * carry those keys through untouched. Dropping them silently changed behaviour:
 * `allowed_subagents` was lost and an orchestrator could no longer spawn anything,
 * `exclude_extensions` was lost and an opt-out became an opt-in.
 */
const MANAGED_FRONTMATTER_KEYS = new Set([
  "description",
  "display_name",
  "tools",
  "load_skills",
  "load_extensions",
  "codemode",
  "mcp",
  "enabled",
  "inherit_context",
  "run_in_background",
  "model",
  "thinking",
  "max_turns",
  "prompt_mode",
  "color",
  "isolation",
  "persist_session",
]);

const FRONTMATTER_OPEN_RE = /^(?:\uFEFF)?---[ \t]*(?:\r\n|\n|\r)/;

/**
 * The UI exposes two booleans (`load_skills` / `load_extensions`); pi-subagents reads
 * the aliases `skills` / `extensions`, which also accept a whitelist. Aliases are
 * carried through by `unmanagedFrontmatter` and only rewritten once we own them.
 */
const OWNED_ALIAS_VALUES = new Set(["none", "all", "true", "false"]);

function parseCodemode(value: unknown): SubagentCodemode {
  if (value === "on" || value === true) return "on";
  if (value === "inherit") return "inherit";
  return "off";
}

function validateSavedCodemode(value: unknown): SubagentCodemode {
  if (value === undefined || value === "inherit" || value === "on" || value === "off") {
    return value === undefined ? "off" : value;
  }
  throw new Error("codemode must be one of: inherit, on, off");
}

function parseMcp(value: unknown): SubagentMcp {
  return value === "on" || value === true ? "on" : "off";
}

/** Undefined when the request names none (an older client): the save then keeps the file's value. */
function validateSavedMcp(value: unknown): SubagentMcp | undefined {
  if (value === undefined || value === "on" || value === "off") return value;
  throw new Error("mcp must be one of: on, off");
}

const BUILTIN_PROFILES: SubagentProfile[] = [
  {
    name: "general-purpose",
    displayName: "General purpose",
    description: "Handle a focused implementation or investigation task",
    systemPrompt: "Work autonomously on the delegated task. Keep the final answer concise and include important files, decisions, and remaining risks.",
    tools: DEFAULT_TOOLS,
    loadSkills: false,
    loadExtensions: false,
    codemode: "off",
    mcp: "off",
    promptMode: "append",
    inheritContext: false,
    runInBackground: false,
    enabled: true,
    scope: "builtin",
  },
  {
    name: "explore",
    displayName: "Explore",
    description: "Quickly inspect a codebase without modifying it",
    systemPrompt: "Explore the codebase to answer the delegated question. Do not modify files. Report concrete findings with file paths and relevant symbols.",
    tools: [...PRESET_READ_ONLY],
    loadSkills: false,
    loadExtensions: false,
    codemode: "off",
    mcp: "off",
    promptMode: "append",
    inheritContext: false,
    runInBackground: false,
    enabled: true,
    scope: "builtin",
  },
  {
    name: "plan",
    displayName: "Plan",
    description: "Design an implementation plan without modifying files",
    systemPrompt: "Produce an implementation-ready plan for the delegated task. Inspect the repository as needed, do not modify files, and call out dependencies, risks, and verification steps.",
    tools: [...PRESET_READ_ONLY],
    loadSkills: false,
    loadExtensions: false,
    codemode: "off",
    mcp: "off",
    promptMode: "append",
    inheritContext: false,
    runInBackground: false,
    enabled: true,
    scope: "builtin",
  },
];

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function booleanValue(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function resourceBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  return Array.isArray(value) || typeof value === "string" ? true : fallback;
}

/**
 * Skill or extension names from a list or a comma-separated string, trimmed and
 * deduplicated. Empty and non-string items are dropped, as pi-subagents does: a stray
 * comma must not make the whole profile unreadable.
 */
export function subagentNameList(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  return [...new Set(items
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean))];
}

/**
 * The names a profile lists in `skills:` or `extensions:`. `undefined` means no list: the
 * key is absent or empty, or holds a switch spelling (`true`, `all`, `none`, ...) that
 * `load_skills` / `load_extensions` fall back to and a save keeps in step with them.
 */
function profileNameList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) return subagentNameList(value);
  if (typeof value !== "string" || OWNED_ALIAS_VALUES.has(value.trim().toLowerCase())) return undefined;
  const names = subagentNameList(value);
  return names.length > 0 ? names : undefined;
}

/** An `extensions:` list; `*` in it loads every extension, as in pi-subagents. */
function profileExtensions(value: unknown): string[] | undefined {
  const names = profileNameList(value);
  return names?.includes("*") ? undefined : names;
}

/** `load_skills` / `load_extensions`, else the alias, where `none` and `false` switch it off. */
function profileResourceSwitch(value: unknown, fallback: boolean): boolean {
  if (typeof value === "string" && ["none", "false"].includes(value.trim().toLowerCase())) return false;
  return resourceBoolean(value, fallback);
}

function stringList(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  return values.map((item) => String(item).trim()).filter(Boolean);
}

function parseTools(value: unknown, fallback: string[]): string[] {
  const tools = stringList(value);
  if (tools.includes("none")) return [];
  if (tools.includes("all") || tools.includes("*")) return [...DEFAULT_TOOLS];
  if (tools.length === 0) return [...fallback];
  return [...new Set(tools.filter((tool) => BUILTIN_TOOLS.has(tool)))];
}

function rawToolValues(value: unknown): string[] {
  return stringList(value);
}

function parseExtensionToolSelectors(value: unknown): string[] {
  return [...new Set(rawToolValues(value).filter((tool) => tool.toLowerCase().startsWith("ext:")))];
}

/** Read existing frontmatter without allowing malformed metadata to be overwritten. */
function readStoredFrontmatter(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  const source = readFileSync(filePath, "utf8");
  const { data } = parseFrontmatter(source);
  if (data) return data;
  if (FRONTMATTER_OPEN_RE.test(source)) {
    throw new Error("Cannot save agent profile: existing frontmatter is invalid");
  }
  return {};
}

/** Keys another runtime owns, in file order, so a save round-trips them. */
function unmanagedFrontmatter(stored: Record<string, unknown>): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(stored)) {
    if (!MANAGED_FRONTMATTER_KEYS.has(key)) preserved[key] = value;
  }
  return preserved;
}

/**
 * pi-web filters `tools` down to the built-ins it can dispatch, which would drop
 * another runtime's `ext:<name>` selectors on every save — carry them through. The
 * Agents panel edits them now: when it names `extensionTools` (an array, even empty) it
 * replaces the stored selectors; an older caller that omits the field keeps them.
 */
function composeToolsField(tools: string[], storedTools: unknown, extensionTools?: readonly string[]): string {
  const storedSelectors = stringList(storedTools).filter((tool) => tool.toLowerCase().startsWith("ext:"));
  const selectors = (extensionTools ?? storedSelectors)
    .map((selector) => selector.trim())
    .filter((selector) => selector.toLowerCase().startsWith("ext:"));
  const combined = [
    ...tools,
    ...selectors.filter((selector) => !tools.some((tool) => tool.toLowerCase() === selector.toLowerCase())),
  ];
  return combined.length > 0 ? combined.join(", ") : "none";
}

/**
 * Keep the alias in step with the boolean the UI owns. A boolean (or a "none" /
 * "all" spelling) is ours to rewrite; a whitelist such as `extensions:
 * pi-advisor-flow` expresses scoping the UI cannot show, so it stays as authored.
 */
function syncFlagAlias(
  frontmatter: Record<string, unknown>,
  alias: string,
  storedValue: unknown,
  flag: boolean,
): void {
  const owned = storedValue === undefined
    || typeof storedValue === "boolean"
    || (typeof storedValue === "string" && OWNED_ALIAS_VALUES.has(storedValue.trim().toLowerCase()));
  if (owned) frontmatter[alias] = flag;
}
function parseProfileFile(filePath: string, scope: SubagentScope): SubagentProfile | null {
  try {
    const source = readFileSync(filePath, "utf8");
    const { data, rest } = parseFrontmatter(source);
    const name = stringValue(data?.name) ?? basename(filePath, ".md");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return null;
    const thinkingValue = stringValue(data?.thinking) as ThinkingLevel | undefined;
    const maxTurnsValue = typeof data?.max_turns === "number" ? Math.floor(data.max_turns) : undefined;
    const tools = parseTools(data?.tools, DEFAULT_TOOLS);
    const codemode = parseCodemode(data?.codemode);
    const skills = profileNameList(data?.skills);
    const extensions = profileExtensions(data?.extensions);
    const disallowedTools = new Set(parseTools(data?.disallowed_tools, []));
    // The deny list is also handed to the runtime, which resolves both sides against the
    // loaded extensions. This parse-time filter is only the cheap literal fast path: it
    // cannot see extension aliases (`ext:codegraph` vs `ext:@scope/pi-codegraph`), so it
    // must never be the only gate.
    const disallowedExtensionTools = parseExtensionToolSelectors(data?.disallowed_tools);
    const deniedKeys = new Set(
      disallowedExtensionTools.map((tool) => normalizeExtensionSelector(tool).toLowerCase()),
    );
    const extensionSelectors = parseExtensionToolSelectors(data?.tools);
    const extensionTools = extensionSelectors
      .filter((tool) => {
        const allowed = normalizeExtensionSelector(tool).toLowerCase();
        return ![...deniedKeys].some((denied) => (
          denied === "*" || allowed === denied || allowed.startsWith(`${denied}/`)
        ));
      });
    return {
      name,
      displayName: stringValue(data?.display_name) ?? name,
      description: stringValue(data?.description) ?? name,
      systemPrompt: rest.trim(),
      tools: tools.filter((tool) => !disallowedTools.has(tool)),
      ...(extensionSelectors.length > 0 ? { extensionTools } : {}),
      ...(disallowedExtensionTools.length > 0 ? { disallowedExtensionTools } : {}),
      ...(skills !== undefined ? { skills } : {}),
      ...(extensions !== undefined ? { extensions } : {}),
      loadSkills: profileResourceSwitch(data?.load_skills ?? data?.skills, false),
      loadExtensions: profileResourceSwitch(data?.load_extensions ?? data?.extensions, extensionSelectors.length > 0),
      codemode,
      mcp: parseMcp(data?.mcp),
      ...(stringValue(data?.model) ? { model: stringValue(data?.model) } : {}),
      ...(isThinkingLevel(thinkingValue) ? { thinking: thinkingValue } : {}),
      ...(maxTurnsValue && maxTurnsValue > 0 ? { maxTurns: maxTurnsValue } : {}),
      inheritContext: booleanValue(data?.inherit_context, false),
      runInBackground: booleanValue(data?.run_in_background, false),
      promptMode: data?.prompt_mode === "replace" ? "replace" : "append",
      ...(stringValue(data?.color) ? { color: stringValue(data?.color) } : {}),
      ...(data?.isolation === "worktree" || data?.isolation === "off" ? { isolation: data.isolation } : {}),
      ...(typeof data?.persist_session === "boolean" ? { persistSession: data.persist_session } : {}),
      enabled: booleanValue(data?.enabled, true),
      scope,
      filePath,
    };
  } catch {
    return null;
  }
}

function isProjectProfilePathAllowed(cwd: string, target: string): boolean {
  return isExistingPathWithinRoots(target, new Set([cwd]));
}

function readProfileDirectory(dir: string, scope: SubagentScope, cwd: string): SubagentProfile[] {
  if (!existsSync(dir)) return [];
  if (scope !== "global" && !isProjectProfilePathAllowed(cwd, dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => parseProfileFile(join(dir, entry.name), scope))
    .filter((profile): profile is SubagentProfile => profile !== null);
}

function profileDirectories(cwd: string): Array<[string, Exclude<SubagentScope, "builtin">]> {
  return [
    [join(getAgentDir(), "agents"), "global"],
    [join(resolve(cwd), ".agents", "agents"), "workspace"],
    [join(resolve(cwd), ".pi", "agents"), "project"],
  ];
}

/**
 * A built-in has no file, so `enabled: false` cannot be written next to it the way
 * it is for a profile on disk. Its off state is a name in `agents/settings.json`
 * instead of a copied-out override file, which would otherwise freeze the built-in
 * prompt at the version it was copied from.
 */
function builtInProfiles(): SubagentProfile[] {
  const disabled = disabledBuiltInSubagents();
  return BUILTIN_PROFILES.map((profile) => ({
    ...profile,
    tools: [...profile.tools],
    enabled: !disabled.has(profile.name.toLowerCase()),
  }));
}

/** Every configured source, including profiles shadowed by a higher-precedence scope. */
export function listSubagentProfileSources(cwd: string): SubagentProfile[] {
  const profiles = builtInProfiles();
  for (const [dir, scope] of profileDirectories(cwd)) {
    profiles.push(...readProfileDirectory(dir, scope, cwd));
  }
  return profiles.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function listSubagentProfiles(cwd: string): SubagentProfile[] {
  // A project or workspace profile is the project's own system prompt and tool
  // grant for a child, so it loads only in a trusted folder, as pi loads
  // `.pi/SYSTEM.md`, skills and prompts.
  const projectTrusted = getProjectTrustStatus(cwd, getAgentDir()).trusted;
  // A same-name file replaces the built-in outright, its own `enabled` included.
  const byName = new Map(builtInProfiles().map((profile) => [profile.name.toLowerCase(), profile]));
  for (const [dir, scope] of profileDirectories(cwd)) {
    if (scope !== "global" && !projectTrusted) continue;
    for (const profile of readProfileDirectory(dir, scope, cwd)) byName.set(profile.name.toLowerCase(), profile);
  }
  return [...byName.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

export function resolveSubagentProfile(cwd: string, name: string): SubagentProfile | undefined {
  return listSubagentProfiles(cwd).find((profile) => profile.name.toLowerCase() === name.trim().toLowerCase() && profile.enabled);
}

function assertProfileName(name: string): string {
  const normalized = name.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(normalized)) {
    throw new Error("Agent name may contain only letters, numbers, dots, underscores, and hyphens");
  }
  return normalized;
}

function writableProfileDirectory(cwd: string, scope: SubagentWritableScope): string {
  if (scope === "global") return join(getAgentDir(), "agents");
  if (scope === "project") return join(resolve(cwd), ".pi", "agents");
  throw new Error("Agent scope must be global or project");
}

function assertWritableProfileDirectory(cwd: string, scope: SubagentWritableScope): string {
  const dir = writableProfileDirectory(cwd, scope);
  if (scope === "global") return dir;

  let existingAncestor = dir;
  while (!existsSync(existingAncestor)) {
    const parent = dirname(existingAncestor);
    if (parent === existingAncestor) throw new Error("Agent profile directory is outside the project root");
    existingAncestor = parent;
  }
  if (!isProjectProfilePathAllowed(cwd, existingAncestor)) {
    throw new Error("Agent profile directory is outside the project root");
  }
  return dir;
}

/** A save names `null` to clear a named list to "all" (the UI's All choice). */
export type SubagentProfileSaveInput =
  Omit<SubagentProfile, "scope" | "filePath" | "skills" | "extensions"> & {
    skills?: string[] | null;
    extensions?: string[] | null;
  };

export function saveSubagentProfile(
  cwd: string,
  scope: SubagentWritableScope,
  profile: SubagentProfileSaveInput,
): SubagentProfile {
  const name = assertProfileName(profile.name);
  const tools = [...new Set(profile.tools.filter((tool) => BUILTIN_TOOLS.has(tool)))];
  const extensionTools = profile.extensionTools === undefined
    ? []
    : [...new Set(profile.extensionTools.map((selector) => selector.trim()).filter((selector) => selector.toLowerCase().startsWith("ext:")))];
  if (profile.thinking && !isThinkingLevel(profile.thinking)) {
    throw new Error(`Invalid thinking level: ${profile.thinking}`);
  }
  if (profile.maxTurns !== undefined && (!Number.isFinite(profile.maxTurns) || profile.maxTurns < 0)) {
    throw new Error("Max turns must be a non-negative number");
  }
  const maxTurns = profile.maxTurns && profile.maxTurns > 0
    ? Math.floor(profile.maxTurns)
    : undefined;
  const displayName = profile.displayName.trim() || name;
  const description = profile.description.trim() || name;
  const systemPrompt = profile.systemPrompt.trim();
  const model = profile.model?.trim() || undefined;
  const loadSkills = profile.loadSkills === true;
  const loadExtensions = profile.loadExtensions === true;
  const codemode = validateSavedCodemode(profile.codemode);
  const requestedMcp = validateSavedMcp(profile.mcp);
  const promptMode = profile.promptMode === "replace" ? "replace" : "append";
  const dir = assertWritableProfileDirectory(cwd, scope);
  mkdirSync(dir, { recursive: true });
  if (scope === "project" && !isProjectProfilePathAllowed(cwd, dir)) {
    throw new Error("Agent profile directory is outside the project root");
  }
  const filePath = join(dir, `${name}.md`);
  const stored = readStoredFrontmatter(filePath);
  const mcp = requestedMcp ?? parseMcp(stored.mcp);
  const managed: Record<string, unknown> = {
    description,
    display_name: displayName,
    tools: composeToolsField([...tools, ...extensionTools], stored.tools, profile.extensionTools),
    load_skills: loadSkills,
    load_extensions: loadExtensions,
    codemode,
    // Written once on, or once the file names it; profiles that never used MCP stay without the key.
    ...(mcp === "on" || stored.mcp !== undefined ? { mcp } : {}),
    enabled: profile.enabled,
    inherit_context: profile.inheritContext,
    run_in_background: profile.runInBackground,
    prompt_mode: promptMode,
  };
  // `null` clears the named list to the switch's "all"; undefined keeps the file's list (older clients).
  const skills = profile.skills === null
    ? undefined
    : profile.skills === undefined
      ? profileNameList(stored.skills)
      : subagentNameList(profile.skills);
  if (profile.skills === null) {
    managed.skills = loadSkills;
  } else if (skills !== undefined) {
    const storedSkills = profileNameList(stored.skills);
    managed.skills = storedSkills !== undefined && JSON.stringify(storedSkills) === JSON.stringify(skills)
      ? stored.skills
      : skills;
  } else {
    syncFlagAlias(managed, "skills", stored.skills, loadSkills);
  }
  let extensions: string[] | undefined;
  if (profile.extensions === null) {
    managed.extensions = loadExtensions;
  } else if (profile.extensions !== undefined) {
    const names = subagentNameList(profile.extensions);
    if (names.includes("*")) {
      managed.extensions = loadExtensions;
    } else {
      extensions = names;
      managed.extensions = extensions;
    }
  } else {
    syncFlagAlias(managed, "extensions", stored.extensions, loadExtensions);
    extensions = profileExtensions(stored.extensions);
  }
  if (model) managed.model = model;
  if (profile.thinking) managed.thinking = profile.thinking;
  if (maxTurns) managed.max_turns = maxTurns;
  if (profile.color?.trim()) managed.color = profile.color.trim();
  if (profile.isolation) managed.isolation = profile.isolation;
  if (profile.persistSession !== undefined) managed.persist_session = profile.persistSession;
  // Managed keys win; keys this app does not own follow in their original order.
  const frontmatter: Record<string, unknown> = { ...managed };
  for (const [key, value] of Object.entries(unmanagedFrontmatter(stored))) {
    if (!(key in frontmatter)) frontmatter[key] = value;
  }
  const yaml = stringifyYaml(frontmatter, { noRefs: true, lineWidth: 1000 }).trimEnd();
  writePrivateFileAtomicSync(filePath, `---\n${yaml}\n---\n\n${systemPrompt}\n`);
  const savedExtensionTools = profile.extensionTools === undefined
    ? stringList(stored.tools).map((tool) => tool.trim()).filter((tool) => tool.toLowerCase().startsWith("ext:"))
    : extensionTools;
  return {
    ...profile,
    name,
    displayName,
    description,
    systemPrompt,
    tools,
    ...(skills !== undefined ? { skills } : { skills: undefined }),
    extensions,
    ...(savedExtensionTools.length > 0 ? { extensionTools: savedExtensionTools } : { extensionTools: undefined }),
    loadSkills,
    loadExtensions,
    codemode,
    mcp,
    ...(model ? { model } : { model: undefined }),
    ...(maxTurns ? { maxTurns } : { maxTurns: undefined }),
    promptMode,
    ...(profile.color ? { color: profile.color } : {}),
    ...(profile.isolation ? { isolation: profile.isolation } : {}),
    ...(profile.persistSession !== undefined ? { persistSession: profile.persistSession } : {}),
    scope,
    filePath,
  };
}

export function deleteSubagentProfile(cwd: string, scope: SubagentWritableScope, name: string): void {
  const safeName = assertProfileName(name);
  const filePath = join(assertWritableProfileDirectory(cwd, scope), `${safeName}.md`);
  if (existsSync(filePath)) unlinkSync(filePath);
}

export function saveProjectSubagentProfile(cwd: string, profile: SubagentProfileSaveInput): SubagentProfile {
  return saveSubagentProfile(cwd, "project", profile);
}

export function deleteProjectSubagentProfile(cwd: string, name: string): void {
  deleteSubagentProfile(cwd, "project", name);
}

type ValidSubagentMetadataData = Record<string, unknown> & {
  version: 1;
  parentSessionId: string;
  parentSessionPath: string;
};

function subagentMetadataData(entries: readonly SessionEntry[]): ValidSubagentMetadataData | null {
  const metaEntry = entries.find((entry) => entry.type === "custom" && entry.customType === SUBAGENT_META_TYPE);
  if (!metaEntry || metaEntry.type !== "custom" || !isRecord(metaEntry.data)) return null;
  const data = metaEntry.data;
  if (data.version !== 1 || typeof data.parentSessionId !== "string" || typeof data.parentSessionPath !== "string") return null;
  return data as ValidSubagentMetadataData;
}

/** The session that spawned this child, from its metadata entry. */
export function readSubagentParentSessionId(entries: readonly SessionEntry[]): string | null {
  return subagentMetadataData(entries)?.parentSessionId ?? null;
}

export function hasSubagentResourceSnapshot(entries: readonly SessionEntry[]): boolean {
  return entries.some((entry) =>
    entry.type === "custom"
    && entry.customType === SUBAGENT_META_TYPE
    && isRecord(entry.data)
    && "resourceSnapshot" in entry.data
  );
}

/** Restore the isolated prompt and tool scope used by a persisted subagent session. */
export function readSubagentSessionResources(
  entries: readonly SessionEntry[],
): SubagentSessionResources | null {
  const data = subagentMetadataData(entries);
  if (!data) return null;
  const snapshot = data.resourceSnapshot;
  // A malformed list narrows to what it names, never back to the whole catalog.
  const skills = isRecord(snapshot) && "skills" in snapshot ? subagentNameList(snapshot.skills) : undefined;
  const extensions = isRecord(snapshot) && "extensions" in snapshot ? subagentNameList(snapshot.extensions) : undefined;
  const loadSkills = isRecord(snapshot) && snapshot.loadSkills === true;
  const loadExtensions = isRecord(snapshot) && snapshot.loadExtensions === true;
  const codemode = isRecord(snapshot) && snapshot.codemode === true;
  const mcp = isRecord(snapshot) && snapshot.mcp === true;
  if (
    isRecord(snapshot)
    && snapshot.version === 1
    && Array.isArray(snapshot.appendSystemPrompt)
    && snapshot.appendSystemPrompt.every((item) => typeof item === "string")
    && (!("codemode" in snapshot) || typeof snapshot.codemode === "boolean")
    && (!("mcp" in snapshot) || typeof snapshot.mcp === "boolean")
    && Array.isArray(snapshot.tools)
    && snapshot.tools.every((item) =>
      typeof item === "string"
      && item.length > 0
      && !SUBAGENT_CONTROL_TOOLS.has(item)
      && ((item === "codemode" && codemode) || BUILTIN_TOOLS.has(item) || loadExtensions)
    )
  ) {
    return {
      ...(skills !== undefined ? { skills } : {}),
      ...(extensions !== undefined ? { extensions } : {}),
      appendSystemPrompt: [...snapshot.appendSystemPrompt],
      tools: [...new Set(snapshot.tools)],
      loadSkills,
      loadExtensions,
      ...(codemode ? { codemode: true as const } : {}),
      ...(mcp ? { mcp: true as const } : {}),
      ...(loadExtensions && snapshot.allExtensionTools === true ? { allExtensionTools: true as const } : {}),
      ...(typeof snapshot.exactSystemPrompt === "string" ? { exactSystemPrompt: snapshot.exactSystemPrompt } : {}),
    };
  }
  return null;
}

export function withSubagentExtensionTools(
  profileTools: readonly string[],
  extensionToolNames: Iterable<string>,
): string[] {
  return [...new Set([
    ...profileTools,
    ...[...extensionToolNames].filter((name) => !SUBAGENT_CONTROL_TOOLS.has(name)),
  ])];
}

/** Every tool the SDK builds in (its `allToolNames`, which the package does not export). */
export const SDK_BUILTIN_TOOLS: readonly string[] = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
/** MCP tools by the SDK's `isMcpToolName()`: `mcp__*` and its three resource tools. */
const MCP_TOOL_PATTERNS = ["mcp__*", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];

/**
 * The SDK tool options of a child, shared by spawn and reopen. A `tools` allowlist is fixed when
 * the session is created, so it admits only tools registered by then: one an extension registers
 * at `session_start` or later would never be callable (#883). A child that loads extensions
 * without `ext:` selectors therefore gets no allowlist: its built-ins are added to none
 * (`noTools: "builtin"`) and the rest excluded, so no extension can switch them on. `ext:`
 * selectors keep the allowlist, since the SDK admits tools by name, not by source.
 */
export function subagentToolOptions(resources: { tools: readonly string[]; allExtensionTools?: boolean; mcp?: boolean }) {
  const excludeTools: string[] = [...SUBAGENT_CONTROL_TOOL_NAMES];
  if (!resources.allExtensionTools && resources.mcp) {
    // MCP tools register as their servers connect, long after the allowlist is fixed, so it
    // admits them by name; `createSubagentMcpPolicyExtension()` keeps out those of extensions the
    // profile did not select. Without Code mode, `codemode` servers register as `deferred`,
    // which only `tool_search` declares to the model.
    const discovery = resources.tools.includes("codemode") ? [] : ["tool_search"];
    return { tools: [...new Set([...resources.tools, ...discovery, ...MCP_TOOL_PATTERNS])], excludeTools };
  }
  if (!resources.allExtensionTools) {
    // An allowlist that names no MCP tool keeps every MCP tool registered for codemode scripts
    // and tool_search, as pi's `--tools` does, so a script could reach one an extension the
    // profile did not select registers. A child's allowlist is its whole scope: exclude them.
    const namesMcp = resources.tools.some((name) => name.startsWith("mcp__"));
    return {
      tools: [...resources.tools],
      excludeTools: namesMcp
        ? excludeTools
        : [...excludeTools, ...MCP_TOOL_PATTERNS.filter((name) => !resources.tools.includes(name))],
    };
  }
  const builtins = resources.tools.filter((name) => SDK_BUILTIN_TOOLS.includes(name));
  // Code mode registers inactive (`defaultActive: false`), so a child that has it names it too.
  const added = resources.tools.includes("codemode") ? [...builtins, "codemode"] : builtins;
  return {
    noTools: "builtin" as const,
    // Only `+name` entries: they add to the default selection instead of forming an allowlist.
    ...(added.length > 0 ? { tools: added.map((name) => `+${name}`) } : {}),
    excludeTools: [...excludeTools, ...SDK_BUILTIN_TOOLS.filter((name) => !builtins.includes(name))],
  };
}

interface SubagentExtensionLike {
  path: string;
  sourceInfo?: { source?: string; origin?: string };
  tools: Map<string, unknown>;
}

/**
 * Normalize one `ext:` selector to its body: a trailing slash and a trailing star-segment
 * are dropped, so `ext:name`, `ext:name/` and `ext:name/*` are one selector. Shared by the
 * allow list and the deny list so the two cannot disagree on what a selector means.
 */
function normalizeExtensionSelector(selector: string): string {
  const body = selector.slice(4).trim().replace(/\/+$/, "");
  return body.endsWith("/*") ? body.slice(0, -2) : body;
}

function extensionPathParts(extension: SubagentExtensionLike): { parentDir: string; baseName: string } {
  const segments = extension.path.replaceAll("\\", "/").split("/");
  return {
    parentDir: segments.at(-2) ?? extension.path,
    baseName: (segments.at(-1) ?? "").replace(/\.[^.]+$/, ""),
  };
}

/**
 * The source a file belongs to. Only package resources have a real identity in
 * `sourceInfo.source`; top-level ones all carry the shared constant `"local"` (settings
 * entry) or `"auto"` (auto-discovered), so they fall back to their own path — otherwise
 * every unrelated local extension would look like one unit to the name gate below.
 */
function extensionSourceKey(extension: SubagentExtensionLike): string {
  const info = extension.sourceInfo;
  const source = info?.source?.trim();
  return source && info?.origin === "package" ? source : extension.path;
}

/**
 * Every spelling an `ext:<name>` selector could use for one extension: the file's parent
 * directory, its basename, and — for package resources only — the npm source name and that
 * name without its scope (a pinned `npm:@scope/pkg@1.2.3` contributes `@scope/pkg`, not the
 * pin). `"local"` / `"auto"` are deliberately never candidates: they are shared constants,
 * so accepting them would turn `ext:local` into "every local extension".
 */
function extensionCandidateNames(extension: SubagentExtensionLike): string[] {
  const { parentDir, baseName } = extensionPathParts(extension);
  const names = [parentDir, baseName];
  const info = extension.sourceInfo;
  if (info?.origin === "package") {
    const source = (info.source ?? "").trim();
    const packageName = parseNpmSource(source)?.name ?? source;
    names.push(packageName, packageName.replace(/^@[^/]+\//, ""));
  }
  return [...new Set(names.map((name) => name.toLowerCase()).filter(Boolean))];
}

/**
 * Map each candidate name to the set of sources that can offer it. A name claimed by more
 * than one source is not addressable: `index.ts`, a shared `extensions/` directory and two
 * packages collapsing to the same unscoped name (`@a/tool`, `@b/tool`) are all common, and
 * a selector for one of them would otherwise grant tools from unrelated extensions. Several
 * files of the `same` source may share a name — they are one unit, not a collision.
 */
function extensionNameOwners(extensions: readonly SubagentExtensionLike[]): Map<string, Set<string>> {
  const owners = new Map<string, Set<string>>();
  for (const extension of extensions) {
    const owner = extensionSourceKey(extension);
    for (const name of extensionCandidateNames(extension)) {
      const claimed = owners.get(name) ?? new Set<string>();
      claimed.add(owner);
      owners.set(name, claimed);
    }
  }
  return owners;
}

interface ExtensionSelectorMatch {
  name: string;
  toolName?: string;
}

/**
 * Resolve one selector against the addressable names found across `every` loaded extension,
 * keeping the longest match, and return the tool name it asked for (if any). Resolving names
 * per extension instead would let `ext:@scope/pkg` bind to the shorter, unrelated name
 * `@scope` offered by a different extension. Extension names are case-insensitive; tool
 * names are matched exactly as authored.
 */
function resolveExtensionSelector(
  selector: string,
  addressableNames: Iterable<string>,
): ExtensionSelectorMatch | null {
  const lower = selector.toLowerCase();
  let best: string | undefined;
  for (const name of addressableNames) {
    if (lower !== name && !lower.startsWith(`${name}/`)) continue;
    if (best === undefined || name.length > best.length) best = name;
  }
  if (best === undefined) return null;
  const toolName = lower === best ? undefined : selector.slice(best.length + 1) || undefined;
  return { name: best, ...(toolName === undefined ? {} : { toolName }) };
}

export function selectSubagentExtensionTools(
  extensions: Iterable<SubagentExtensionLike>,
  selectors: readonly string[],
  deniedSelectors: readonly string[] = [],
): string[] {
  const normalizeAll = (values: readonly string[]) => values
    .filter((selector) => selector.toLowerCase().startsWith("ext:"))
    .map((selector) => normalizeExtensionSelector(selector))
    .filter(Boolean);
  const wanted = normalizeAll(selectors);
  const denied = normalizeAll(deniedSelectors);
  if (wanted.length === 0) return [];
  const loaded = [...extensions];
  const owners = extensionNameOwners(loaded);
  const addressable = new Set([...owners].filter(([, claimed]) => claimed.size === 1).map(([name]) => name));
  const everyExtension = wanted.includes("*");
  const denyEveryExtension = denied.includes("*");
  // Allow and deny are resolved with the *same* candidate names, so a deny written with one
  // alias (`ext:codegraph`) also covers a grant written with another (`ext:@scope/pkg/tool`).
  const resolveAll = (values: readonly string[]) => values.flatMap((selector) => {
    if (selector === "*") return [];
    const match = resolveExtensionSelector(selector, addressable);
    return match === null ? [] : [match];
  });
  const matches = resolveAll(wanted);
  const denials = resolveAll(denied);

  const selected: string[] = [];
  for (const extension of loaded) {
    const toolNames = [...extension.tools.keys()];
    const owned = new Set(extensionCandidateNames(extension).filter((name) => addressable.has(name)));
    const ownedMatches = matches.filter((match) => owned.has(match.name));
    if (!everyExtension && ownedMatches.length === 0) continue;
    const ownedDenials = denials.filter((match) => owned.has(match.name));
    const covers = (match: ExtensionSelectorMatch, toolName: string) => (
      match.toolName === undefined || match.toolName === toolName
    );
    selected.push(...toolNames.filter((toolName) => {
      const granted = everyExtension || ownedMatches.some((match) => covers(match, toolName));
      if (!granted || denyEveryExtension) return false;
      return !ownedDenials.some((match) => covers(match, toolName));
    }));
  }
  return [...new Set(selected)];
}

/** An installed package's root and the source its settings entry names. */
export interface SubagentPackageRoot {
  source: string;
  root: string;
}

/**
 * The packages the child's settings configure, with their installed roots, read through pi's
 * own package manager (`listConfiguredPackages()`: settings and the filesystem, never an
 * install). Called inside the override, after the SDK has applied project trust, reloaded the
 * settings and installed missing packages for that pass, so it sees what the loader resolved.
 */
export function configuredPackageRoots(cwd: string, agentDir: string, settingsManager: SettingsManager): () => SubagentPackageRoot[] {
  return () => new DefaultPackageManager({ cwd, agentDir, settingsManager }).listConfiguredPackages()
    .flatMap(({ source, installedPath }) => (installedPath ? [{ source, root: resolve(installedPath) }] : []));
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The extension as pi will describe it: pi assigns package `sourceInfo` only after the
 * `extensionsOverride` returns, so a package's files still read as top-level here and
 * `extensions: some-package` matched nothing. A file under a configured package's installed
 * root takes that package's source, as pi's own path metadata gives it (the deepest root wins).
 */
function withPackageSource(extension: SubagentExtensionLike, roots: readonly SubagentPackageRoot[]): SubagentExtensionLike {
  if (extension.sourceInfo?.origin === "package" || !isAbsolute(extension.path)) return extension;
  const path = resolve(extension.path);
  let owner: SubagentPackageRoot | undefined;
  for (const root of roots) {
    if (isWithin(root.root, path) && (!owner || root.root.length > owner.root.length)) owner = root;
  }
  return owner ? { ...extension, sourceInfo: { source: owner.source, origin: "package" } } : extension;
}

/**
 * Keep only the extensions an `extensions:` list names, after the SDK has loaded them, as
 * pi-subagents does. A dropped extension binds no handlers, tools, commands or providers,
 * but its factory has already run once: this scopes the child, it is not a sandbox. Names
 * resolve like `ext:` selectors (directory, file or package name, case-insensitive), so a
 * name two sources claim keeps neither; package names come from `packageRoots`. pi-web's own
 * inline extensions always stay, as do the built-ins a child with `mcp: on` names
 * (`SUBAGENT_MCP_EXTENSION_PATHS`). The SDK calls the override on every reload, so the scope
 * holds without further wiring.
 */
export function scopeSubagentExtensions(names: readonly string[], packageRoots?: () => readonly SubagentPackageRoot[]) {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return (base: LoadExtensionsResult): LoadExtensionsResult => {
    const roots = packageRoots?.() ?? [];
    const described = base.extensions.map((extension) => withPackageSource(extension, roots));
    const owners = extensionNameOwners(described);
    const extensions = base.extensions.filter((extension, index) => (
      extension.path.startsWith("<inline:")
      || SUBAGENT_MCP_EXTENSION_PATHS.includes(extension.path)
      || extensionCandidateNames(described[index]).some((name) => wanted.has(name) && owners.get(name)?.size === 1)
    ));
    const kept = new Set(extensions.map((extension) => extension.path));
    const dropped = new Set(base.extensions.map((extension) => extension.path).filter((path) => !kept.has(path)));
    const errors = dropped.size === 0
      ? base.errors
      : base.errors.filter((error) => (
          !dropped.has(error.path)
          && ![...dropped].some((path) => error.error.endsWith(` conflicts with ${path}`))
        ));
    const { runtime } = base;
    // Registrations queued by a dropped extension's factory would still reach the model runtime.
    runtime.pendingProviderRegistrations = runtime.pendingProviderRegistrations.filter((item) => kept.has(item.extensionPath));
    runtime.pendingNativeProviderRegistrations = runtime.pendingNativeProviderRegistrations.filter((item) => kept.has(item.extensionPath));
    runtime.pendingVirtualModelRegistrations = runtime.pendingVirtualModelRegistrations.filter((item) => kept.has(item.extensionPath));
    return { ...base, extensions, errors };
  };
}

/**
 * The built-ins a child with `mcp: on` loads, by the paths the pi CLI's `-e builtin:<name>`
 * takes: listed there, they load under `noExtensions` too, with the `builtin:mcp` path the MCP
 * host and the read-only policy recognise (`lib/mcp-command.ts`). Their factories come from
 * `createSubagentMcpExtensions()`.
 */
export const SUBAGENT_MCP_EXTENSION_PATHS: readonly string[] = ["builtin:tool-search", "builtin:mcp"];

/** The extension half of a child's resource loader options, shared by spawn and reopen. */
export function subagentExtensionLoaderOptions(
  resources: { loadExtensions: boolean; extensions?: readonly string[]; mcp?: boolean },
  packageRoots?: () => readonly SubagentPackageRoot[],
) {
  return {
    noExtensions: !resources.loadExtensions,
    ...(resources.mcp ? { additionalExtensionPaths: [...SUBAGENT_MCP_EXTENSION_PATHS] } : {}),
    ...(resources.loadExtensions && resources.extensions !== undefined
      ? { extensionsOverride: scopeSubagentExtensions(resources.extensions, packageRoots) }
      : {}),
  };
}

/**
 * A persisted `running` / `queued` status with no live child was left by a process that
 * stopped mid-run. Every listing must settle it, or a restart leaves a spinner forever.
 */
export function settleOrphanedSubagentStatus(status: SubagentStatus): SubagentStatus {
  return status === "running" || status === "queued" ? "interrupted" : status;
}

export function readSubagentRun(entries: readonly SessionEntry[], sessionId: string, sessionPath: string): SubagentRunInfo | null {
  const data = subagentMetadataData(entries);
  if (!data) return null;
  const lifecycleEntry = [...entries].reverse().find((entry) =>
    entry.type === "custom" && (entry.customType === SUBAGENT_RESULT_TYPE || entry.customType === SUBAGENT_STATUS_TYPE)
  );
  const resultEntry = lifecycleEntry?.type === "custom" && lifecycleEntry.customType === SUBAGENT_RESULT_TYPE
    ? lifecycleEntry
    : undefined;
  const result = resultEntry?.type === "custom" && isRecord(resultEntry.data) ? resultEntry.data : undefined;
  const statusEntry = lifecycleEntry?.type === "custom" && lifecycleEntry.customType === SUBAGENT_STATUS_TYPE
    ? lifecycleEntry
    : undefined;
  const statusData = statusEntry?.type === "custom" && isRecord(statusEntry.data) ? statusEntry.data : undefined;
  const persistedStatus = result && (result.status === "completed" || result.status === "failed" || result.status === "aborted")
    ? result.status
    : statusData?.version === 1 && (statusData.status === "queued" || statusData.status === "running")
      ? statusData.status
      : "interrupted";
  return {
    sessionId,
    sessionPath,
    parentSessionId: data.parentSessionId,
    parentToolCallId: typeof data.parentToolCallId === "string" ? data.parentToolCallId : "",
    profile: typeof data.profile === "string" ? data.profile : "general-purpose",
    description: typeof data.description === "string" ? data.description : "Subagent",
    task: typeof data.task === "string" ? data.task : "",
    runInBackground: data.runInBackground === true,
    status: persistedStatus,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : "",
    ...(result && typeof result.completedAt === "string" ? { completedAt: result.completedAt } : {}),
    ...(result && typeof result.result === "string" ? { result: result.result } : {}),
    ...(result && typeof result.error === "string" ? { error: result.error } : {}),
    ...(typeof data.worktreePath === "string" ? { worktreePath: data.worktreePath } : {}),
    ...(typeof data.worktreeBranch === "string" ? { worktreeBranch: data.worktreeBranch } : {}),
    ...(result && typeof result.worktreeCleanupError === "string" ? { worktreeCleanupError: result.worktreeCleanupError } : {}),
    ...(result && typeof result.worktreeExists === "boolean" ? { worktreeExists: result.worktreeExists } : {}),
  };
}
