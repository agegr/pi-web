import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import { isRecord } from "./is-record";
import { errorMessage } from "./errors";

// Locked read-modify-write of the global `settings.json` for the keys pi's
// SettingsManager has no setter for (`defaultTools`). The lock is the one
// SettingsManager takes on the same path, so neither overwrites the other.

// pi's SettingsManager and these helpers hold the lock for a read or a write
// of one small file, milliseconds. `retries: 10` alone takes `retry`'s default
// backoff of 1 s, 2 s, 4 s, …, so Settings' parallel reads of this file queued
// for up to 7 s each. pi itself retries every 20 ms; this backoff starts there
// and still waits a few seconds in all for a holder that is slow.
const LOCK_OPTIONS = {
  realpath: false,
  retries: { retries: 10, factor: 2, minTimeout: 20, maxTimeout: 500 },
};

export function getGlobalSettingsPath(agentDir = getAgentDir()): string {
  return join(agentDir, "settings.json");
}

function parseSettings(path: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  // As pi's SettingsManager reads it: an empty file is no settings, and a
  // byte-order mark (Notepad, Windows PowerShell 5.1's UTF-8) is not JSON.
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    // The path is in the message, because the parser's text alone does not
    // say which file is broken. The error stays a `SyntaxError`, and the file
    // stays where it is: pi reads and writes the same file, and it refuses
    // every write until the user repairs it by hand.
    const reason = errorMessage(error);
    throw new SyntaxError(`${path}: ${reason}`);
  }
  if (!isRecord(parsed)) throw new Error("Invalid settings.json: expected an object");
  return parsed;
}

/** The raw `defaultTools` entries, `+name` / `-name` modifiers included; undefined when unset. */
export function defaultToolEntries(settings: Record<string, unknown>): string[] | undefined {
  if (settings.defaultTools === undefined) return undefined;
  if (
    !Array.isArray(settings.defaultTools)
    || settings.defaultTools.some((name) => typeof name !== "string")
  ) {
    throw new Error("Invalid settings.json: defaultTools must be an array of strings");
  }
  return [...settings.defaultTools as string[]];
}

/** Read the settings under the lock; a missing file reads as `{}` without being created. */
export async function readGlobalSettings<T>(
  settingsPath: string,
  read: (settings: Record<string, unknown>) => T,
): Promise<T> {
  if (!existsSync(settingsPath)) return read({});
  const release = await lockfile.lock(settingsPath, LOCK_OPTIONS);
  try {
    return read(parseSettings(settingsPath));
  } finally {
    await release();
  }
}

/**
 * Change the settings under the lock and write them back with mode 0600. `update`
 * mutates the object it is given; a file that does not parse is left untouched.
 */
export async function updateGlobalSettings<T>(
  settingsPath: string,
  update: (settings: Record<string, unknown>) => T,
): Promise<T> {
  mkdirSync(dirname(settingsPath), { recursive: true });
  try {
    writeFileSync(settingsPath, "{}", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const release = await lockfile.lock(settingsPath, LOCK_OPTIONS);
  try {
    const settings = parseSettings(settingsPath);
    const result = update(settings);
    writeFileSync(settingsPath, JSON.stringify(settings, null, 2), "utf8");
    chmodSync(settingsPath, 0o600);
    return result;
  } finally {
    await release();
  }
}
