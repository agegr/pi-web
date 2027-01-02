import { rmSync, statSync } from "node:fs";
import { checkWebPassword, getWebPasswordFile, readWebPassword, writeWebPassword } from "../bin/web-password.js";
import { isLoopbackBind } from "./bind-address";

/**
 * The password browsers sign in with: PI_WEB_PASSWORD, or the one set in
 * Settings or by `pi-web set-password`. Server only, and without the pi SDK,
 * since proxy.ts asks here on every request.
 */
export interface WebPassword {
  value: string;
  source: "environment" | "stored";
}

interface Store {
  /** What the stored password was read from: path, and the file's times, size and inode. */
  key: string | null;
  value: string;
  /** Phone access runs: a file that goes away or is emptied does not open the server. */
  held: boolean;
  onChange: Map<string, () => void>;
}

// proxy.ts, the routes and instrumentation-node.ts each have their own copy of this module.
const STORE: symbol = Symbol.for("pi-web:web-password");

function store(): Store {
  return ((globalThis as Record<symbol, unknown>)[STORE] ??= { key: null, value: "", held: false, onChange: new Map() }) as Store;
}

/**
 * The file is looked at each time, and read when it is another: a password set
 * by another process counts from the next request on, without a restart. One
 * that cannot be read throws, and the request fails instead of passing.
 */
function storedPassword(): string {
  const state = store();
  const file = getWebPasswordFile();
  const found = statSync(file, { throwIfNoEntry: false });
  const key = found ? `${file}\0${found.mtimeMs}:${found.size}:${found.ino}` : file;
  if (key === state.key) return state.value;
  const value = found ? readWebPassword(file) : "";
  // Deleted or emptied by hand, which does not open a server that others can reach.
  if (!value && state.value && (state.held || !isLoopbackBind())) return state.value;
  const changed = state.key !== null && value !== state.value;
  state.key = key;
  state.value = value;
  if (changed) for (const listener of state.onChange.values()) listener();
  return value;
}

export function currentWebPassword(): WebPassword | null {
  // Empty means unset, so a server can be started without the variable's password.
  if (process.env.PI_WEB_PASSWORD) return { value: process.env.PI_WEB_PASSWORD, source: "environment" };
  const value = storedPassword();
  return value ? { value, source: "stored" } : null;
}

export function saveWebPassword(password: string): void {
  writeWebPassword(password);
  storedPassword();
}

export function removeWebPassword(): void {
  rmSync(getWebPasswordFile(), { force: true });
  storedPassword();
}

export { checkWebPassword };

/** While phone access runs, a password file deleted or emptied by hand does not open the server to phones. */
export function holdWebPassword(held: boolean): void {
  store().held = held;
}

/** Told when the stored password is another, whoever changed it; one listener per name. */
export function onWebPasswordChange(name: string, listener: () => void): void {
  store().onChange.set(name, listener);
}
