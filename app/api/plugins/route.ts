import { NextResponse } from "next/server";
import { existsSync, readFileSync, statSync } from "fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import {
  CONFIG_DIR_NAME,
  DefaultPackageManager,
  getAgentDir,
  SettingsManager,
  type PackageSource,
  type ResolvedPaths,
  type ResolvedResource,
} from "@earendil-works/pi-coding-agent";
import { cwdAccessRefusal, getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { getProjectTrustStatus } from "@/lib/project-trust";
import { isPluginSourceCheckable, toPluginScope } from "@/lib/plugin-updates";
import { invalidateModelRuntimeWithExtensions } from "@/lib/model-runtime";
import type {
  PluginDiagnostic,
  PluginPackageInfo,
  PluginResourceCounts,
  PluginResourceInfo,
  PluginResourceKind,
  PluginScope,
  PluginStandaloneExtensionInfo,
  PluginsBulkResponse,
  PluginsResponse,
  PluginToggleResult,
} from "@/lib/api-types";
import { errorMessage } from "@/lib/errors";

export const dynamic = "force-dynamic";

type PluginAction = "install" | "remove" | "update" | "disable" | "enable" | "disable-extension" | "enable-extension";

function emptyCounts(): PluginResourceCounts {
  return { extensions: 0, skills: 0, prompts: 0, themes: 0 };
}

function keyFor(source: string, scope: PluginScope): string {
  return `${scope}\0${source}`;
}

function getPackageSource(entry: PackageSource): string {
  return typeof entry === "string" ? entry : entry.source;
}

function isDisabledPackage(entry: PackageSource): boolean {
  if (typeof entry === "string") return false;
  return (
    Array.isArray(entry.extensions) && entry.extensions.length === 0 &&
    Array.isArray(entry.skills) && entry.skills.length === 0 &&
    Array.isArray(entry.prompts) && entry.prompts.length === 0 &&
    Array.isArray(entry.themes) && entry.themes.length === 0
  );
}

function getDisabledPackages(settingsManager: SettingsManager): Map<string, boolean> {
  const disabled = new Map<string, boolean>();
  for (const entry of settingsManager.getGlobalSettings().packages ?? []) {
    disabled.set(keyFor(getPackageSource(entry), "global"), isDisabledPackage(entry));
  }
  for (const entry of settingsManager.getProjectSettings().packages ?? []) {
    disabled.set(keyFor(getPackageSource(entry), "project"), isDisabledPackage(entry));
  }
  return disabled;
}

/**
 * An enabled entry that is an object: it filters the package's resources, or
 * sets `autoload`. Disabling replaces its resource lists, and Pi Web keeps no
 * copy, so enabling it again cannot bring the filters back.
 */
function hasEntrySettings(entry: PackageSource): boolean {
  return typeof entry === "object" && !isDisabledPackage(entry);
}

const FILTERED_PACKAGE_ERROR =
  "Has resource filters, which disabling would remove; use the package's own switch";

/**
 * Disables or re-enables the given packages of one scope with a single
 * settings write. Returns the sources that scope does not configure, and with
 * `keepEntrySettings` the ones left enabled because disabling would drop
 * their filters.
 *
 * An entry already in the requested state is left exactly as it is, and
 * enabling keeps every key except the emptied resource lists (`autoload` on a
 * project entry, say), so neither drops what the entry configures.
 */
function setPackagesDisabled(
  settingsManager: SettingsManager,
  sources: readonly string[],
  scope: PluginScope,
  disabled: boolean,
  { keepEntrySettings = false }: { keepEntrySettings?: boolean } = {},
): { missing: Set<string>; kept: Set<string> } {
  const current = scope === "project"
    ? settingsManager.getProjectSettings().packages ?? []
    : settingsManager.getGlobalSettings().packages ?? [];
  const missing = new Set(sources);
  const kept = new Set<string>();
  let changed = false;
  const next = current.map((entry): PackageSource => {
    const source = getPackageSource(entry);
    if (!sources.includes(source)) return entry;
    missing.delete(source);
    if (isDisabledPackage(entry) === disabled) return entry;
    if (disabled && keepEntrySettings && hasEntrySettings(entry)) {
      kept.add(source);
      return entry;
    }
    changed = true;
    if (disabled) {
      return {
        ...(typeof entry === "string" ? { source: entry } : entry),
        extensions: [],
        skills: [],
        prompts: [],
        themes: [],
      };
    }
    if (typeof entry === "string") return source;
    const rest = { ...entry };
    delete rest.extensions;
    delete rest.skills;
    delete rest.prompts;
    delete rest.themes;
    return Object.keys(rest).length > 1 ? rest : source;
  });
  if (changed) {
    if (scope === "project") settingsManager.setProjectPackages(next);
    else settingsManager.setPackages(next);
  }
  return { missing, kept };
}

/** pi's `isLocalPath()`, which it does not export: any source without a remote prefix. */
function isLocalPackageSource(source: string): boolean {
  return !/^(npm|git|github|http|https|ssh|builtin):/.test(source.trim());
}

/**
 * Removes the entry the listing showed, then uninstalls what pi installed for
 * it. The panel sends the source exactly as settings.json stores it, and a
 * local path there is relative to the scope's settings folder (the agent dir,
 * or the project's `.pi`). pi's `removeAndPersist()` takes CLI input instead,
 * a path relative to the cwd, so it never matched a relative local entry and
 * removed nothing. A local package has nothing installed; `remove()` only
 * uninstalls npm and git sources, which read the same from any folder.
 */
async function removePackage(
  packageManager: DefaultPackageManager,
  settingsManager: SettingsManager,
  source: string,
  scope: PluginScope,
): Promise<boolean> {
  const current = scope === "project"
    ? settingsManager.getProjectSettings().packages ?? []
    : settingsManager.getGlobalSettings().packages ?? [];
  const next = current.filter((entry) => getPackageSource(entry).trim() !== source);
  if (next.length === current.length) return false;
  await packageManager.remove(source, { local: scope === "project" });
  if (scope === "project") settingsManager.setProjectPackages(next);
  else settingsManager.setPackages(next);
  await settingsManager.flush();
  const [failed] = settingsManager.drainErrors();
  if (failed) throw new Error(failed.path ? `${failed.path}: ${failed.error.message}` : failed.error.message);
  return true;
}

/**
 * Switches one standalone extension the way pi's `pi config` does
 * (`toggleTopLevelResource()` in its config selector): the pattern is the
 * extension's path relative to its base dir (the auto-discovery folder's, or
 * the scope's settings folder: the agent dir or the project's `.pi`); `+`/`-`/`!`
 * entries whose target is that pattern go (plain entries stay), and one
 * `+pattern` or `-pattern` is appended to the scope's `extensions`. Only an
 * extension the scope lists is written, never a path the request makes up.
 * Returns false when the scope lists no such extension.
 */
async function setStandaloneExtensionEnabled(
  packageManager: DefaultPackageManager,
  settingsManager: SettingsManager,
  { cwd, agentDir, path, scope, enabled }: {
    cwd: string;
    agentDir: string;
    path: string;
    scope: PluginScope;
    enabled: boolean;
  },
): Promise<boolean> {
  const resolved = await packageManager.resolve(async () => "skip");
  const resource = resolved.extensions.find((item) => (
    item.metadata.origin === "top-level"
    && toPluginScope(item.metadata.scope) === scope
    && item.path === path
  ));
  if (!resource) return false;
  const baseDir = resource.metadata.baseDir ?? (scope === "project" ? join(cwd, CONFIG_DIR_NAME) : agentDir);
  const pattern = resource.metadata.source === "builtin" ? resource.path : relative(baseDir, resource.path);
  const settings = scope === "project" ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
  // A plain entry is what lists a settings path; dropping it with the
  // overrides (as the TUI's user-scope toggle does) would drop the extension
  // itself, leaving nothing to switch back on. Only overrides go, as in pi's
  // project-scope override (`setProjectTopLevelOverride()`).
  // pi reads `/` and `\` alike on Windows: an entry left for its other spelling
  // would still count, and a `-` wins over the `+` added here.
  const toSlashes = (target: string) => target.split(sep).join("/");
  const next = (settings.extensions ?? []).filter((entry) => (
    !(entry.startsWith("!") || entry.startsWith("+") || entry.startsWith("-"))
    || toSlashes(entry.slice(1)) !== toSlashes(pattern)
  ));
  next.push(`${enabled ? "+" : "-"}${pattern}`);
  if (scope === "project") settingsManager.setProjectExtensionPaths(next);
  else settingsManager.setExtensionPaths(next);
  await settingsManager.flush();
  const [failed] = settingsManager.drainErrors();
  if (failed) throw new Error(failed.path ? `${failed.path}: ${failed.error.message}` : failed.error.message);
  return true;
}

/**
 * The bulk form of enable/disable behind the panel's "Enable all" /
 * "Disable all". Each package gets its own result, so one the route refuses
 * (an untrusted project, a package removed since the panel loaded, a filtered
 * package it would have to strip to disable) does not stop the rest.
 *
 * SettingsManager never throws a failed load or write: it skips the write,
 * records the error, and `flush()` still resolves. Those errors are read back
 * and charged to their scope, or an unreadable settings.json would be reported
 * as a successful toggle.
 */
async function setPackageListDisabled(
  settingsManager: SettingsManager,
  packages: readonly { source: string; scope: PluginScope }[],
  disabled: boolean,
  projectTrusted: boolean,
): Promise<PluginToggleResult[]> {
  const errors = new Map<string, string>();
  for (const scope of ["global", "project"] as const) {
    const sources = packages.filter((pkg) => pkg.scope === scope).map((pkg) => pkg.source);
    if (sources.length === 0) continue;
    if (scope === "project" && !projectTrusted) {
      for (const source of sources) {
        errors.set(keyFor(source, scope), "Project resources must be trusted before modifying project plugins");
      }
      continue;
    }
    // "Disable all" must not wipe filters the operator set up by hand.
    const { missing, kept } = setPackagesDisabled(settingsManager, sources, scope, disabled, {
      keepEntrySettings: true,
    });
    for (const source of missing) errors.set(keyFor(source, scope), "Package is not configured");
    for (const source of kept) errors.set(keyFor(source, scope), FILTERED_PACKAGE_ERROR);
  }
  await settingsManager.flush();
  const settingsErrors = new Map<string, string>();
  for (const { scope, path, error } of settingsManager.drainErrors()) {
    if (!settingsErrors.has(scope)) settingsErrors.set(scope, path ? `${path}: ${error.message}` : error.message);
  }
  return packages.map((pkg) => {
    // A settings file that failed to load also reads as "not configured", so
    // its error wins. An untrusted project is never loaded and records none.
    const error = settingsErrors.get(pkg.scope) ?? errors.get(keyFor(pkg.source, pkg.scope));
    return error ? { ...pkg, error } : { ...pkg };
  });
}

function readPackageList(value: unknown): { source: string; scope: PluginScope }[] | null {
  if (!Array.isArray(value)) return null;
  const packages = new Map<string, { source: string; scope: PluginScope }>();
  for (const item of value) {
    const source = typeof item?.source === "string" ? item.source.trim() : "";
    if (!source) return null;
    const scope = toPluginScope(item.scope);
    packages.set(keyFor(source, scope), { source, scope });
  }
  return [...packages.values()];
}

function addCount(counts: PluginResourceCounts, kind: keyof PluginResourceCounts): void {
  counts[kind] += 1;
}

function getResourceName(path: string, kind: PluginResourceKind): string {
  const file = basename(path);
  const ext = extname(file);
  if (kind === "skill" && file.toLowerCase() === "skill.md") return basename(dirname(path));
  if ((kind === "extension" || kind === "theme" || kind === "prompt") && ext) {
    if (kind === "extension" && /^index\.(ts|js)$/.test(file)) return basename(dirname(path));
    return file.slice(0, -ext.length);
  }
  return file;
}

function getRelativePath(resource: ResolvedResource): string {
  const baseDir = resource.metadata.baseDir;
  if (!baseDir) return resource.path;
  const rel = relative(baseDir, resource.path);
  // Normalize to forward slashes so API output is stable across platforms
  // (Node's path.relative returns backslashes on Windows).
  return rel && !rel.startsWith("..") ? rel.split(sep).join("/") : resource.path;
}

function toResourceInfo(resource: ResolvedResource, kind: PluginResourceKind): PluginResourceInfo {
  return {
    kind,
    name: getResourceName(resource.path, kind),
    path: resource.path,
    relativePath: getRelativePath(resource),
  };
}

function getConfiguredVersion(source: string): string | undefined {
  const npmSpec = source.startsWith("npm:") ? source.slice(4) : undefined;
  if (npmSpec) {
    const lastAt = npmSpec.lastIndexOf("@");
    const packageNameEnd = npmSpec.startsWith("@") ? npmSpec.indexOf("/", 1) : 0;
    if (lastAt > packageNameEnd) return npmSpec.slice(lastAt + 1) || undefined;
    return undefined;
  }

  if (source.startsWith("git:") || /^[a-z]+:\/\//.test(source)) {
    const lastAt = source.lastIndexOf("@");
    const lastSlash = source.lastIndexOf("/");
    const lastColon = source.lastIndexOf(":");
    if (lastAt > Math.max(lastSlash, lastColon)) return source.slice(lastAt + 1) || undefined;
  }
  return undefined;
}

function readPackageMetadata(installedPath?: string): { packageName?: string; version?: string; description?: string } {
  if (!installedPath) return {};
  try {
    const stats = statSync(installedPath);
    const packageJsonPath = stats.isDirectory()
      ? join(installedPath, "package.json")
      : join(dirname(installedPath), "package.json");
    if (!existsSync(packageJsonPath)) return {};
    const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
      name?: unknown;
      version?: unknown;
      description?: unknown;
    };
    return {
      packageName: typeof parsed.name === "string" ? parsed.name : undefined,
      version: typeof parsed.version === "string" ? parsed.version : undefined,
      description: typeof parsed.description === "string" ? parsed.description : undefined,
    };
  } catch {
    return {};
  }
}

function collectResource(
  resource: ResolvedResource,
  kind: keyof PluginResourceCounts,
  countsByPackage: Map<string, PluginResourceCounts>,
  resourcesByPackage: Map<string, PluginResourceInfo[]>,
  totals: PluginResourceCounts,
): void {
  if (!resource.enabled || resource.metadata.origin !== "package") return;
  const source = resource.metadata.source;
  const scope = toPluginScope(resource.metadata.scope);
  const key = keyFor(source, scope);
  const counts = countsByPackage.get(key) ?? emptyCounts();
  addCount(counts, kind);
  addCount(totals, kind);
  countsByPackage.set(key, counts);
  const resources = resourcesByPackage.get(key) ?? [];
  const resourceKind = kind === "extensions"
    ? "extension"
    : kind === "skills"
      ? "skill"
      : kind === "prompts"
        ? "prompt"
        : "theme";
  resources.push(toResourceInfo(resource, resourceKind));
  resourcesByPackage.set(key, resources);
}

function collectResources(paths: ResolvedPaths): {
  countsByPackage: Map<string, PluginResourceCounts>;
  resourcesByPackage: Map<string, PluginResourceInfo[]>;
  standaloneExtensions: PluginStandaloneExtensionInfo[];
  totals: PluginResourceCounts;
} {
  const countsByPackage = new Map<string, PluginResourceCounts>();
  const resourcesByPackage = new Map<string, PluginResourceInfo[]>();
  const totals = emptyCounts();
  for (const resource of paths.extensions) collectResource(resource, "extensions", countsByPackage, resourcesByPackage, totals);
  for (const resource of paths.skills) collectResource(resource, "skills", countsByPackage, resourcesByPackage, totals);
  for (const resource of paths.prompts) collectResource(resource, "prompts", countsByPackage, resourcesByPackage, totals);
  for (const resource of paths.themes) collectResource(resource, "themes", countsByPackage, resourcesByPackage, totals);
  const standaloneExtensions = paths.extensions
    .filter((resource) => resource.metadata.origin === "top-level")
    .map((resource): PluginStandaloneExtensionInfo => ({
      ...toResourceInfo(resource, "extension"),
      kind: "extension",
      scope: toPluginScope(resource.metadata.scope),
      enabled: resource.enabled,
    }));
  totals.extensions += standaloneExtensions.filter((extension) => extension.enabled).length;
  return { countsByPackage, resourcesByPackage, standaloneExtensions, totals };
}

async function readPlugins(cwd: string): Promise<PluginsResponse> {
  const agentDir = getAgentDir();
  const projectTrust = getProjectTrustStatus(cwd, agentDir);
  const settingsManager = SettingsManager.create(cwd, agentDir, {
    projectTrusted: projectTrust.trusted,
  });
  const packageManager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
  });

  const diagnostics: PluginDiagnostic[] = [];
  let countsByPackage = new Map<string, PluginResourceCounts>();
  let resourcesByPackage = new Map<string, PluginResourceInfo[]>();
  let standaloneExtensions: PluginStandaloneExtensionInfo[] = [];
  let totals = emptyCounts();
  const disabledByPackage = getDisabledPackages(settingsManager);

  try {
    const resolved = await packageManager.resolve(async (source) => {
      diagnostics.push({
        type: "warning",
        source,
        message: "Package is configured but not installed yet.",
      });
      return "skip";
    });
    ({ countsByPackage, resourcesByPackage, standaloneExtensions, totals } = collectResources(resolved));
  } catch (error) {
    diagnostics.push({
      type: "error",
      message: errorMessage(error),
    });
  }

  const packages = packageManager.listConfiguredPackages().map((pkg) => {
    const scope = toPluginScope(pkg.scope);
    const key = keyFor(pkg.source, scope);
    const disabled = disabledByPackage.get(key) ?? false;
    const counts = countsByPackage.get(key) ?? emptyCounts();
    const resources = resourcesByPackage.get(key) ?? [];
    const resourceCount = counts.extensions + counts.skills + counts.prompts + counts.themes;
    const packageMetadata = readPackageMetadata(pkg.installedPath);
    if (!pkg.installedPath) {
      diagnostics.push({
        type: "warning",
        source: pkg.source,
        message: "Configured package path was not found.",
      });
    }
    return {
      source: pkg.source,
      scope,
      canCheckForUpdates: isPluginSourceCheckable(pkg.source),
      filtered: pkg.filtered,
      disabled,
      installedPath: pkg.installedPath,
      packageName: packageMetadata.packageName,
      version: packageMetadata.version,
      configuredVersion: getConfiguredVersion(pkg.source),
      description: packageMetadata.description,
      counts,
      resources,
      status: disabled ? "disabled" : resourceCount > 0 ? "loaded" : pkg.installedPath ? "installed" : "missing",
    } satisfies PluginPackageInfo;
  });

  return {
    packages,
    standaloneExtensions,
    totals,
    diagnostics,
    projectResourcesLoaded: projectTrust.trusted,
  };
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cwd = searchParams.get("cwd") ?? "";

  try {
    const refused = await cwdAccessRefusal(cwd);
    if (refused) return refused;
    return NextResponse.json(await readPlugins(cwd));
  } catch (error) {
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

// POST /api/plugins body: { action, source?, scope?, cwd }
// enable/disable also take { packages: [{ source, scope }] } in place of
// source/scope and add per-package `results` to the response.
// enable-extension/disable-extension take { path, scope }: a standalone
// extension's path as the listing reports it.
export async function POST(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }

  try {
    const body = await req.json() as {
      action?: PluginAction;
      source?: string;
      scope?: PluginScope;
      packages?: unknown;
      path?: unknown;
      cwd?: string;
    };
    if (!body.cwd) return NextResponse.json({ error: "cwd required" }, { status: 400 });
    if (!body.action) return NextResponse.json({ error: "action required" }, { status: 400 });
    const allowedRoots = await getAllowedFileRoots();
    if (!isExistingFilePathAllowed(body.cwd, allowedRoots)) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

    const agentDir = getAgentDir();
    const projectTrust = getProjectTrustStatus(body.cwd, agentDir);
    const settingsManager = SettingsManager.create(body.cwd, agentDir, {
      projectTrusted: projectTrust.trusted,
    });

    if (body.packages !== undefined) {
      if (body.action !== "enable" && body.action !== "disable") {
        return NextResponse.json({ error: "packages is only supported by enable and disable" }, { status: 400 });
      }
      const packages = readPackageList(body.packages);
      if (!packages) {
        return NextResponse.json({ error: "packages must be a list of { source, scope }" }, { status: 400 });
      }
      const results = await setPackageListDisabled(
        settingsManager,
        packages,
        body.action === "disable",
        projectTrust.trusted,
      );
      return NextResponse.json({ ...(await readPlugins(body.cwd)), results } satisfies PluginsBulkResponse);
    }

    const scope = toPluginScope(body.scope);
    if (scope === "project" && !projectTrust.trusted) {
      return NextResponse.json(
        { error: "Project resources must be trusted before modifying project plugins" },
        { status: 403 },
      );
    }
    const packageManager = new DefaultPackageManager({
      cwd: body.cwd,
      agentDir,
      settingsManager,
    });
    const source = body.source?.trim();
    const local = scope === "project";

    if (body.action === "install") {
      if (!source) return NextResponse.json({ error: "source required" }, { status: 400 });
      await packageManager.installAndPersist(source, { local });
    } else if (body.action === "remove") {
      if (!source) return NextResponse.json({ error: "source required" }, { status: 400 });
      if (!await removePackage(packageManager, settingsManager, source, scope)) {
        return NextResponse.json({ error: `No matching package found for ${source}` }, { status: 404 });
      }
    } else if (body.action === "update") {
      if (!source && !projectTrust.trusted && packageManager.listConfiguredPackages().some((pkg) => pkg.scope === "project")) {
        return NextResponse.json(
          { error: "Project resources must be trusted before updating project plugins" },
          { status: 403 },
        );
      }
      // pi updates only npm and git sources. Its update() also reads a local
      // source as CLI input relative to the cwd (see removePackage), so a local
      // entry stored relative to its settings folder would not be found.
      if (!source || !isLocalPackageSource(source)) await packageManager.update(source);
    } else if (body.action === "disable-extension" || body.action === "enable-extension") {
      if (typeof body.path !== "string" || !body.path) {
        return NextResponse.json({ error: "path required" }, { status: 400 });
      }
      const found = await setStandaloneExtensionEnabled(packageManager, settingsManager, {
        cwd: body.cwd,
        agentDir,
        path: body.path,
        scope,
        enabled: body.action === "enable-extension",
      });
      if (!found) {
        return NextResponse.json({ error: `No matching extension found for ${body.path}` }, { status: 404 });
      }
    } else if (body.action === "disable") {
      if (!source) return NextResponse.json({ error: "source required" }, { status: 400 });
      setPackagesDisabled(settingsManager, [source], scope, true);
      await settingsManager.flush();
    } else if (body.action === "enable") {
      if (!source) return NextResponse.json({ error: "source required" }, { status: 400 });
      setPackagesDisabled(settingsManager, [source], scope, false);
      await settingsManager.flush();
    } else {
      return NextResponse.json({ error: `Unsupported action: ${body.action}` }, { status: 400 });
    }

    return NextResponse.json(await readPlugins(body.cwd));
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  } finally {
    // The provider lists share one extension-loaded runtime, and a package can
    // add or drop a provider; an update that failed halfway may have, too. An
    // in-place update keeps the package's path, so its new code shows after
    // /reload, or once a session start in a project has moved the SDK's
    // extension factory cache, when the runtime is next built (at the latest
    // when it expires).
    invalidateModelRuntimeWithExtensions();
  }
}
