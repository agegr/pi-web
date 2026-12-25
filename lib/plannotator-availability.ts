// Whether a folder's pi settings configure the Plannotator plan-mode package.
// Reads only settings (no session, no resource loading): the composer shows its
// plan-mode switch on a fresh conversation before any session exists.

import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { packageEntrySource, isDisabledPackageEntry } from "./package-entry";
import { getProjectTrustStatus } from "./project-trust";

function namesPlannotator(source: string): boolean {
  return source.toLowerCase().includes("plannotator");
}

function hasConfiguredPlannotator(entries: readonly unknown[] | undefined): boolean {
  if (!Array.isArray(entries)) return false;
  return entries.some((entry) => !isDisabledPackageEntry(entry) && namesPlannotator(packageEntrySource(entry)));
}

/** Whether a cwd's effective (global + trusted project) settings configure Plannotator. */
export function isPlannotatorConfigured(cwd: string): boolean {
  try {
    const agentDir = getAgentDir();
    const projectTrusted = getProjectTrustStatus(cwd, agentDir).trusted;
    const settings = SettingsManager.create(cwd, agentDir, { projectTrusted });
    const global = settings.getGlobalSettings() as { packages?: unknown[]; extensions?: unknown[] };
    const project: { packages?: unknown[]; extensions?: unknown[] } = projectTrusted
      ? settings.getProjectSettings() as { packages?: unknown[]; extensions?: unknown[] }
      : {};
    if (hasConfiguredPlannotator(global.packages) || hasConfiguredPlannotator(project.packages)) return true;
    // A local extension entry pointing inside an installed Plannotator folder.
    const extensionEntries = [...(global.extensions ?? []), ...(project.extensions ?? [])];
    return extensionEntries.some((entry) => typeof entry === "string" && namesPlannotator(entry));
  } catch {
    return false;
  }
}
