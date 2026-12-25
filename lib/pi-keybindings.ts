import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { DEFAULT_INTERRUPT_KEYS, parseKeyId } from "./interrupt-key";
import { isRecord } from "./is-record";

/**
 * The keys pi's `app.interrupt` is bound to in the agent directory's keybindings.json, read
 * as pi's KeybindingsManager does (the SDK exports only its type): one key or a list, an empty
 * list for none, `interrupt` as the name older files use. No file, a file that is not JSON and
 * a value pi would refuse all mean pi's default.
 */
export function readInterruptKeys(path = join(getAgentDir(), "keybindings.json")): readonly string[] {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return DEFAULT_INTERRUPT_KEYS;
  }
  if (!isRecord(config)) return DEFAULT_INTERRUPT_KEYS;
  const value = Object.hasOwn(config, "app.interrupt") ? config["app.interrupt"] : config.interrupt;
  const keys: unknown[] = Array.isArray(value) ? value : [value];
  const valid = keys.filter((key): key is string => typeof key === "string" && parseKeyId(key) !== null);
  return valid.length === keys.length ? valid : DEFAULT_INTERRUPT_KEYS;
}
