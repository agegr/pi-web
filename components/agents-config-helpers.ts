import { isThinkingLevel } from "@/lib/thinking-levels";
import type { SubagentProfile } from "@/lib/subagents";
import type { PluginsResponse } from "@/lib/api-types";

// Settings › Agents' pure helpers, apart from the component so tests import them.

/** A profile as the editor holds it: where it is stored is not part of the draft. */
export type EditableProfile = Omit<SubagentProfile, "scope" | "filePath"> & { extensionTools: string[] };

/** The draft as compared for unsaved changes: allow-list and selector order is not part of it. */
export function withSortedTools(profile: EditableProfile): EditableProfile {
  return {
    ...profile,
    tools: [...profile.tools].sort(),
    extensionTools: [...profile.extensionTools].sort(),
    ...(profile.extensions ? { extensions: [...profile.extensions].sort() } : {}),
  };
}

export function editableProfile(profile: SubagentProfile): EditableProfile {
  return {
    name: profile.name,
    displayName: profile.displayName,
    description: profile.description,
    systemPrompt: profile.systemPrompt,
    tools: [...profile.tools],
    extensionTools: [...(profile.extensionTools ?? [])],
    loadSkills: profile.loadSkills,
    ...(profile.skills !== undefined ? { skills: [...profile.skills] } : {}),
    loadExtensions: profile.loadExtensions,
    codemode: profile.codemode ?? "off",
    mcp: profile.mcp ?? "off",
    ...(profile.extensions !== undefined ? { extensions: [...profile.extensions] } : {}),
    promptMode: profile.promptMode,
    ...(profile.model ? { model: profile.model } : {}),
    ...(profile.thinking ? { thinking: profile.thinking } : {}),
    ...(profile.maxTurns ? { maxTurns: profile.maxTurns } : {}),
    inheritContext: profile.inheritContext,
    runInBackground: profile.runInBackground,
    enabled: profile.enabled,
  };
}

/**
 * The model a profile reference names. It may end in pi's `:<thinking level>` (`provider/model:high`),
 * which the runtime reads as the model plus its level; a listed id that contains a colon matches whole.
 */
export function profileModelBase(reference: string, isListed: (reference: string) => boolean): string {
  if (isListed(reference)) return reference;
  const colon = reference.lastIndexOf(":");
  const level = reference.slice(colon + 1);
  return colon > 0 && isThinkingLevel(level) ? reference.slice(0, colon) : reference;
}

export function profileKey(profile: Pick<SubagentProfile, "scope" | "name">): string {
  return `${profile.scope}:${profile.name}`;
}

// Extension pickers and the tools an extension registers, for the Agents panel.

export interface ExtensionSourceInfo {
  path?: string;
  source?: string;
  origin?: string;
}

export interface SessionToolEntry {
  name: string;
  description?: string;
  sourceInfo?: unknown;
}

export interface ExtensionOption {
  name: string;
  label: string;
}

export interface ExtensionToolOption {
  selector: string;
  extension: string;
  aliases: string[];
  tool: string;
  description?: string;
}

function pathParts(path: string): { parentDir: string; baseName: string } {
  const segments = path.replaceAll("\\", "/").split("/").filter(Boolean);
  const baseName = (segments.at(-1) ?? "").replace(/\.[^.]+$/, "");
  return { parentDir: segments.at(-2) ?? "", baseName };
}

/** A top-level extension file's selector name: its basename, or its folder for `index.ts`. */
export function extensionNameFromPath(path: string): string {
  const { parentDir, baseName } = pathParts(path);
  return /^index$/i.test(baseName) ? parentDir : baseName;
}

function isSyntheticExtensionPath(path: string): boolean {
  return path.startsWith("builtin:") || path.startsWith("<inline:");
}

function npmPackageName(source: string): string | undefined {
  if (!source.toLowerCase().startsWith("npm:")) return undefined;
  const spec = source.slice(4).trim();
  return spec.match(/^(@?[^@]+(?:\/[^@]+)?)(?:@.+)?$/)?.[1];
}

/**
 * The name an `ext:` selector (or an `extensions:` list) uses for one extension, as
 * `extensionCandidateNames()` on the server resolves it: an npm package name without its
 * version pin, the configured source for another package, else the extension file's
 * basename (or folder for `index.ts`). Synthetic built-in and inline extensions have none.
 */
export function extensionSelectorName(info: ExtensionSourceInfo | undefined): string | undefined {
  if (!info) return undefined;
  const path = typeof info.path === "string" ? info.path : "";
  if (isSyntheticExtensionPath(path)) return undefined;
  const source = typeof info.source === "string" ? info.source.trim() : "";
  const packageName = npmPackageName(source);
  if (packageName) return packageName;
  if (info.origin === "package" && source && !/^(auto|local)$/i.test(source)) return source;
  if (path) return extensionNameFromPath(path);
  return source && !/^(auto|local)$/i.test(source) ? source : undefined;
}

function extensionAliases(info: ExtensionSourceInfo | undefined): string[] {
  if (!info) return [];
  const path = typeof info.path === "string" ? info.path : "";
  if (isSyntheticExtensionPath(path)) return [];
  const source = typeof info.source === "string" ? info.source.trim() : "";
  const names: string[] = [];
  if (path) {
    const { parentDir, baseName } = pathParts(path);
    names.push(parentDir, baseName);
  }
  const packageName = npmPackageName(source);
  if (packageName) {
    names.push(packageName, packageName.replace(/^@[^/]+\//, ""));
  } else if (source && !/^(auto|local)$/i.test(source)) {
    names.push(source);
  }
  return [...new Set(names.map((name) => name.toLowerCase()).filter(Boolean))];
}

/** Extension names a profile's `extensions:` list or `tools: ext:` selector can pick. */
export function pluginExtensionOptions(
  data: Pick<PluginsResponse, "packages" | "standaloneExtensions">,
): ExtensionOption[] {
  const options = new Map<string, ExtensionOption>();
  for (const pkg of data.packages ?? []) {
    if (pkg.disabled) continue;
    if (pkg.resources && !pkg.resources.some((resource) => resource.kind === "extension")) continue;
    const name = extensionSelectorName({ source: pkg.source, origin: "package" });
    if (!name) continue;
    const key = name.toLowerCase();
    if (!options.has(key)) options.set(key, { name, label: pkg.packageName ?? name });
  }
  for (const extension of data.standaloneExtensions ?? []) {
    if (extension.enabled === false) continue;
    const name = extensionSelectorName({ path: extension.path, source: "auto" });
    if (!name) continue;
    const key = name.toLowerCase();
    if (!options.has(key)) options.set(key, { name, label: extension.name || name });
  }
  return [...options.values()].sort((left, right) => left.label.localeCompare(right.label));
}

const NON_EXTENSION_TOOLS = new Set([
  "read", "bash", "powershell", "edit", "write", "grep", "find", "ls",
  "codemode", "tool_search",
  "Agent", "get_subagent_result", "steer_subagent", "stop_subagent",
  "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
]);

function sourceInfoRecord(value: unknown): ExtensionSourceInfo | undefined {
  return value && typeof value === "object" ? value as ExtensionSourceInfo : undefined;
}

/** One checkbox row per extension tool a session has registered. */
export function extensionToolOptions(tools: readonly SessionToolEntry[]): ExtensionToolOption[] {
  const options = new Map<string, ExtensionToolOption>();
  for (const tool of tools) {
    if (NON_EXTENSION_TOOLS.has(tool.name) || tool.name.startsWith("mcp__")) continue;
    const info = sourceInfoRecord(tool.sourceInfo);
    const extension = extensionSelectorName(info);
    if (!extension) continue;
    const selector = `ext:${extension}/${tool.name}`;
    const key = `${extension.toLowerCase()}/${tool.name}`;
    if (!options.has(key)) {
      options.set(key, {
        selector,
        extension,
        aliases: extensionAliases(info),
        tool: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
      });
    }
  }
  return [...options.values()].sort((left, right) => left.tool.localeCompare(right.tool) || left.extension.localeCompare(right.extension));
}

function selectorBody(selector: string): string {
  return selector.trim().slice(4).trim().replace(/\/+$/, "");
}

function isWholeExtensionSelector(selector: string, option: ExtensionToolOption): boolean {
  const lower = selectorBody(selector).toLowerCase();
  return lower === "*" || option.aliases.includes(lower);
}

function isSpecificToolSelector(selector: string, option: ExtensionToolOption): boolean {
  const normalized = selector.trim();
  if (!normalized.toLowerCase().startsWith("ext:")) return false;
  const body = normalized.slice(4).trim();
  const suffix = `/${option.tool}`;
  if (!body.endsWith(suffix)) return false;
  return option.aliases.includes(body.slice(0, -suffix.length).toLowerCase());
}

/** Whether a tool row is granted by a whole-extension selector or its own selector. */
export function extensionToolGranted(selectors: readonly string[], option: ExtensionToolOption): boolean {
  return selectors.some((selector) => {
    if (!selector.trim().toLowerCase().startsWith("ext:")) return false;
    return isWholeExtensionSelector(selector, option) || isSpecificToolSelector(selector, option);
  });
}

export function extensionGranted(selectors: readonly string[], name: string): boolean {
  const wanted = name.toLowerCase();
  return selectors.some((selector) => {
    const trimmed = selector.trim();
    return trimmed.toLowerCase().startsWith("ext:") && selectorBody(trimmed).toLowerCase() === wanted;
  });
}

export function toggleExtensionGrant(selectors: readonly string[], name: string, checked: boolean): string[] {
  if (checked) {
    if (extensionGranted(selectors, name)) return [...selectors];
    return [...selectors, `ext:${name}`];
  }
  const wanted = name.toLowerCase();
  return selectors.filter((selector) => {
    const trimmed = selector.trim();
    return !(trimmed.toLowerCase().startsWith("ext:") && selectorBody(trimmed).toLowerCase() === wanted);
  });
}

/**
 * Toggle one extension tool. Turning a tool off while a whole-extension selector grants it
 * replaces that selector with individual selectors for the other tools the session lists:
 * the profile syntax has no per-tool deny. `shortcut: tools registered after the session
 * listed it are dropped from the expansion, reopen the session to see them`.
 */
export function toggleExtensionTool(
  selectors: readonly string[],
  option: ExtensionToolOption,
  checked: boolean,
  allOptions: readonly ExtensionToolOption[],
): string[] {
  if (checked) {
    if (extensionToolGranted(selectors, option)) return [...selectors];
    return [...selectors, option.selector];
  }
  const removed = new Set<string>();
  const covering: string[] = [];
  for (const selector of selectors) {
    const trimmed = selector.trim();
    if (!trimmed.toLowerCase().startsWith("ext:")) continue;
    if (isWholeExtensionSelector(trimmed, option)) covering.push(selector);
    else if (isSpecificToolSelector(trimmed, option)) removed.add(selector);
  }
  const next = selectors.filter((selector) => !removed.has(selector) && !covering.includes(selector));
  for (const whole of covering) {
    for (const other of allOptions) {
      if (other.selector === option.selector) continue;
      if (!isWholeExtensionSelector(whole, other)) continue;
      if (extensionToolGranted(next, other)) continue;
      next.push(other.selector);
    }
  }
  return [...new Set(next)];
}

/** Selectors the panel cannot show as a tool or extension row, kept as raw checkboxes. */
export function unrepresentedExtensionSelectors(
  selectors: readonly string[],
  options: readonly ExtensionToolOption[],
  extensionNames: readonly string[],
): string[] {
  const knownExtensions = new Set(extensionNames.map((name) => name.toLowerCase()));
  return selectors.filter((selector) => {
    const trimmed = selector.trim();
    if (!trimmed.toLowerCase().startsWith("ext:")) return false;
    const body = selectorBody(trimmed).toLowerCase();
    if (body === "*") return true;
    if (knownExtensions.has(body)) return false;
    return !options.some((option) => isWholeExtensionSelector(trimmed, option) || isSpecificToolSelector(trimmed, option));
  });
}
