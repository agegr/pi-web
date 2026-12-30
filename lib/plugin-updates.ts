import { execFile } from "child_process";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { promisify } from "util";
import {
  DefaultPackageManager,
  getAgentDir,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { gt, maxSatisfying, rcompare, valid, validRange } from "semver";
import type { PluginScope, PluginUpdateResult } from "@/lib/api-types";
import { nodeCliInvocation } from "./node-cli";
import { parseNpmSource } from "./npm-source";
import { isPiOffline } from "./pi-offline";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";
import { getProjectTrustStatus } from "./project-trust";
import { errorMessage } from "./errors";

const execFileAsync = promisify(execFile);

type ConfiguredPackage = {
  source: string;
  scope: "user" | "project";
  installedPath?: string;
};

type CommandRunner = (
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
) => Promise<string>;

type CheckOptions = {
  packages?: ConfiguredPackage[];
  npmCommand?: string[];
  runCommand?: CommandRunner;
};

/** `project` stays `project`; anything else is a global package. */
export function toPluginScope(scope: unknown): PluginScope {
  return scope === "project" ? "project" : "global";
}

/** The ref a git source is pinned to, after the first `@` of its path as pi reads it: it may hold a `/`. */
export function gitSourceRef(source: string): string | undefined {
  const value = source.startsWith("git:") ? source.slice(4).trim() : source.trim();
  let path = value.match(/^git@[^:]+:(.+)$/)?.[1];
  if (path === undefined && value.includes("://")) {
    try {
      path = new URL(value).pathname;
    } catch {
      return undefined;
    }
  }
  path ??= value.slice(value.indexOf("/") + 1);
  const at = path.indexOf("@");
  return at < 0 ? undefined : path.slice(at + 1) || undefined;
}

export function isPluginSourceCheckable(source: string): boolean {
  const npm = parseNpmSource(source);
  if (npm) return valid(npm.version ?? "") === null;
  if (source.startsWith("git:") || /^(https?|ssh|git):\/\//i.test(source)) {
    return gitSourceRef(source) === undefined;
  }
  return false;
}

function result(
  pkg: ConfiguredPackage,
  state: PluginUpdateResult["state"],
  message?: string,
): PluginUpdateResult {
  const npm = parseNpmSource(pkg.source);
  return {
    source: pkg.source,
    scope: toPluginScope(pkg.scope),
    displayName: npm?.name ?? pkg.source,
    type: npm ? "npm" : "git",
    state,
    message,
  };
}

/**
 * The environment of an update check's `npm view` / `git` child: the host's
 * without `PORT`, `NODE_ENV`, `NEXT_*` and `PI_WEB_PASSWORD` (ADR 0001). npm
 * runs in the project folder and reads its `.npmrc`, which expands `${VAR}`
 * from this environment into the registry it names, auth tokens included.
 */
export function updateCheckEnvironment(
  overrides?: NodeJS.ProcessEnv,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return sanitizeProjectCommandEnvironment(overrides ? { ...base, ...overrides } : base);
}

async function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<string> {
  // A bare `npm` resolves to `npm.cmd` on Windows, which `execFile` cannot
  // spawn (CVE-2024-27980); run the bundled `npm-cli.js` through `node`.
  const invocation = command === "npm" ? nodeCliInvocation("npm", args) : { command, args };
  const { stdout } = await execFileAsync(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: updateCheckEnvironment(options.env),
    encoding: "utf8",
    timeout: 10_000,
  });
  return stdout;
}

function readInstalledVersion(installedPath: string): string {
  const parsed = JSON.parse(readFileSync(join(installedPath, "package.json"), "utf8")) as {
    version?: unknown;
  };
  if (typeof parsed.version !== "string" || !valid(parsed.version)) {
    throw new Error("Installed package version is unavailable.");
  }
  return parsed.version;
}

function readLatestVersion(stdout: string, range?: string): string {
  const parsed = JSON.parse(stdout.trim()) as unknown;
  if (typeof parsed === "string" && valid(parsed)) return parsed;
  if (Array.isArray(parsed)) {
    const versions = parsed.filter((value): value is string => typeof value === "string" && valid(value) !== null);
    const latest = range ? maxSatisfying(versions, range) : versions.sort(rcompare)[0];
    if (latest) return latest;
  }
  throw new Error("Unexpected response from npm view.");
}

async function checkNpmPackage(
  pkg: ConfiguredPackage,
  cwd: string,
  npmCommand: string[] | undefined,
  runner: CommandRunner,
): Promise<PluginUpdateResult> {
  if (!pkg.installedPath || !existsSync(pkg.installedPath)) {
    return result(pkg, "error", "Package is not installed.");
  }
  const npm = parseNpmSource(pkg.source);
  if (!npm) return result(pkg, "unsupported");
  const [command = "npm", ...commandArgs] = npmCommand ?? [];
  if (!command) return result(pkg, "error", "Invalid npmCommand.");
  const current = readInstalledVersion(pkg.installedPath);
  const stdout = await runner(
    command,
    [...commandArgs, "view", npm.spec, "version", "--json"],
    { cwd },
  );
  const range = npm.version ? validRange(npm.version) ?? undefined : undefined;
  const latest = readLatestVersion(stdout, range);
  return result(pkg, gt(latest, current) ? "update-available" : "up-to-date");
}

async function checkGitPackage(
  pkg: ConfiguredPackage,
  runner: CommandRunner,
): Promise<PluginUpdateResult> {
  if (!pkg.installedPath || !existsSync(pkg.installedPath)) {
    return result(pkg, "error", "Package is not installed.");
  }
  const options = {
    cwd: pkg.installedPath,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  };
  const local = (await runner("git", ["rev-parse", "HEAD"], options)).trim();
  const upstream = await runner("git", ["rev-parse", "--abbrev-ref", "@{upstream}"], options)
    .then((value) => value.trim())
    .catch(() => "");
  const ref = upstream.startsWith("origin/")
    ? `refs/heads/${upstream.slice("origin/".length)}`
    : "HEAD";
  const remoteOutput = await runner("git", ["ls-remote", "origin", ref], options);
  const remote = remoteOutput.match(/^([0-9a-f]{40,64})\s+/m)?.[1];
  if (!remote) throw new Error(`Failed to determine remote ${ref}.`);
  return result(pkg, local === remote ? "up-to-date" : "update-available");
}

export async function checkPluginUpdates(
  cwd: string,
  filter?: { source?: string; scope?: PluginScope },
  options: CheckOptions = {},
): Promise<PluginUpdateResult[]> {
  let packages = options.packages;
  let npmCommand = options.npmCommand;
  if (!packages) {
    const agentDir = getAgentDir();
    const projectTrust = getProjectTrustStatus(cwd, agentDir);
    const settingsManager = SettingsManager.create(cwd, agentDir, {
      projectTrusted: projectTrust.trusted,
    });
    packages = new DefaultPackageManager({ cwd, agentDir, settingsManager }).listConfiguredPackages();
    npmCommand ??= settingsManager.getNpmCommand();
  }

  const selected = packages.filter((pkg) => {
    if (!filter?.source) return true;
    return pkg.source === filter.source && toPluginScope(pkg.scope) === filter.scope;
  });
  const runner = options.runCommand ?? runCommand;

  return Promise.all(selected.map(async (pkg) => {
    if (!isPluginSourceCheckable(pkg.source)) {
      return result(pkg, "unsupported", "Pinned or local packages cannot be checked automatically.");
    }
    if (isPiOffline()) {
      return result(pkg, "error", "Update checks are disabled while PI_OFFLINE is set.");
    }
    try {
      return parseNpmSource(pkg.source)
        ? await checkNpmPackage(pkg, cwd, npmCommand, runner)
        : await checkGitPackage(pkg, runner);
    } catch (error) {
      return result(pkg, "error", errorMessage(error));
    }
  }));
}
