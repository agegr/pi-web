import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { Client, type ConnectConfig, type SFTPWrapper, type ClientChannel } from "ssh2";
import { getSessionEntries, readSessionHead, resolveSessionPath } from "./session-reader";

/**
 * pi-web's own remote connection layer. One SSH connection per session is shared
 * by the file API, the terminal and the agent tools. Nothing is mirrored locally:
 * operations run on the remote machine through SFTP or an SSH channel.
 */

export interface RemoteState {
  version: 1;
  connected: boolean;
  command?: string;
  cwd?: string;
  host?: string;
  port?: number;
  username?: string;
  label?: string;
  /** Fingerprint of a host key trusted for the first time in this connection. */
  trustedHostKey?: string;
}

export interface ParsedSshTarget {
  host: string;
  port: number;
  username: string;
  identityFiles: string[];
  agent?: string;
  label: string;
  command: string;
  /** The host name as typed (an ssh config alias), before HostName resolution. */
  alias?: string;
}

export interface RemoteRuntime {
  state: RemoteState;
  client: RemoteClient;
}

export class RemoteError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "RemoteError";
    this.status = status;
  }
}

declare global {
  var __piWebRemoteSessions: Map<string, RemoteRuntime> | undefined;
  var __piWebRemoteStateWrite: Promise<void> | undefined;
  var __piWebRemoteSessionWorkspaces: Map<string, string> | undefined;
  var __piWebRemoteConnects: Map<string, Promise<unknown>> | undefined;
}

const TIMEOUT_MS = 15_000;
const REMOTE_EXEC_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

function stateFilePath(): string {
  const dir = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
  return path.join(dir, "pi-web-remote-sessions.json");
}

function readStateFile(): Record<string, RemoteState> {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFilePath(), "utf8")) as unknown;
    return raw && typeof raw === "object" ? raw as Record<string, RemoteState> : {};
  } catch {
    return {};
  }
}

function writeStateFile(all: Record<string, RemoteState>): Promise<void> {
  const write = async () => {
    const file = stateFilePath();
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(all, null, 2), "utf8");
    await fs.promises.rename(tmp, file);
  };
  const next = (globalThis.__piWebRemoteStateWrite ?? Promise.resolve()).catch(() => {}).then(write);
  globalThis.__piWebRemoteStateWrite = next.catch(() => {});
  return next;
}

async function legacyState(sessionId: string): Promise<RemoteState | null> {
  try {
    const file = await resolveSessionPath(sessionId);
    if (!file) return null;
    let found: RemoteState | null = null;
    for (const entry of getSessionEntries(file)) {
      if (entry.type !== "custom") continue;
      const custom = entry as { customType?: string; data?: unknown };
      if (custom.customType !== "pi-ssh-remote-state") continue;
      const data = custom.data as Partial<RemoteState> | null | undefined;
      if (!data || typeof data !== "object") continue;
      found = {
        version: 1,
        connected: data.connected === true,
        ...(typeof data.command === "string" && data.command ? { command: data.command } : {}),
        ...(typeof data.cwd === "string" && data.cwd ? { cwd: data.cwd } : {}),
      };
    }
    return found;
  } catch {
    return null;
  }
}

function normalizeLocalCwd(cwd: string): string {
  return path.resolve(cwd);
}

function sessionWorkspaceMap(): Map<string, string> {
  return globalThis.__piWebRemoteSessionWorkspaces ??= new Map();
}

/**
 * New sessions have no file on disk yet when the first prompt runs, so the
 * session -> workspace mapping must stay in memory until session-reader can
 * resolve the id from its file.
 */
export function rememberRemoteSessionWorkspace(sessionId: string, cwd: string): void {
  if (!sessionId || !cwd) return;
  const map = sessionWorkspaceMap();
  map.delete(sessionId);
  map.set(sessionId, normalizeLocalCwd(cwd));
  while (map.size > 2000) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * The connection key is the local workspace folder, not the session id: a
 * session created from a fresh page starts under `pending:<cwd>`, while an
 * existing session is keyed by its id. Both map to the same workspace so New
 * (and other sessions of that folder) keep the connected remote.
 */
export async function remoteStateKey(sessionId: string | null | undefined): Promise<string | null> {
  if (!sessionId) return null;
  if (sessionId.startsWith("pending:")) {
    const cwd = sessionId.slice("pending:".length);
    return cwd ? `pending:${normalizeLocalCwd(cwd)}` : sessionId;
  }
  const remembered = sessionWorkspaceMap().get(sessionId);
  if (remembered) return `pending:${remembered}`;
  try {
    const file = await resolveSessionPath(sessionId);
    if (file) {
      const cwd = readSessionHead(file)?.header?.cwd;
      if (typeof cwd === "string" && cwd) {
        rememberRemoteSessionWorkspace(sessionId, cwd);
        return `pending:${normalizeLocalCwd(cwd)}`;
      }
    }
  } catch { /* an unknown id stays its own key */ }
  return sessionId;
}

function moveRuntime(fromKey: string, toKey: string): void {
  if (fromKey === toKey) return;
  const runtime = runtimeMap().get(fromKey);
  if (!runtime) return;
  const previous = runtimeMap().get(toKey);
  if (previous && previous !== runtime) previous.client.close();
  runtimeMap().delete(fromKey);
  runtimeMap().set(toKey, runtime);
}

async function adoptStateAlias(key: string, all: Record<string, RemoteState>, sourceKey: string): Promise<RemoteState> {
  const state = { ...all[sourceKey]! };
  all[key] = state;
  delete all[sourceKey];
  moveRuntime(sourceKey, key);
  await writeStateFile(all);
  return state;
}

async function migrateAliasState(key: string, all: Record<string, RemoteState>): Promise<RemoteState | null> {
  for (const sourceKey of Object.keys(all)) {
    if (sourceKey === key) continue;
    if (await remoteStateKey(sourceKey) === key) return adoptStateAlias(key, all, sourceKey);
  }
  return null;
}

export async function getRemoteState(sessionId: string | null | undefined): Promise<RemoteState | null> {
  if (!sessionId) return null;
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  const all = readStateFile();
  if (all[key]) return all[key]!;
  if (key !== sessionId && all[sessionId]) return adoptStateAlias(key, all, sessionId);
  const migrated = await migrateAliasState(key, all);
  if (migrated) return migrated;
  const legacy = await legacyState(sessionId);
  if (legacy) {
    all[key] = legacy;
    await writeStateFile(all);
  }
  return legacy;
}

/** The stored state, without consulting the legacy session entry. */
export function getStoredRemoteState(sessionId: string): RemoteState | null {
  return readStateFile()[sessionId] ?? null;
}

export async function saveRemoteState(sessionId: string, state: RemoteState): Promise<void> {
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  const all = readStateFile();
  all[key] = state;
  if (key !== sessionId && all[sessionId]) delete all[sessionId];
  await writeStateFile(all);
}

/** Kept for callers that start a real session after a fresh page; state already lives at the workspace key. */
export async function promotePendingRemoteState(sessionId: string, cwd: string | null | undefined): Promise<void> {
  if (!cwd) return;
  const pendingKey = `pending:${normalizeLocalCwd(cwd)}`;
  const all = readStateFile();
  if (all[pendingKey] || all[sessionId]) return;
  const state = await getRemoteState(pendingKey);
  if (state) all[pendingKey] = state;
}

function shellWords(input: string): string[] {
  const chars = Array.from(input.trim());
  const words: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i]!;
    const next = chars[i + 1];
    if (quote) {
      if (char === quote) { quote = null; continue; }
      // A backslash escapes only shell metacharacters, so Windows path separators stay literal.
      if (char === "\\" && quote === '"' && next !== undefined && /["\\]/.test(next)) {
        current += next;
        i += 1;
        continue;
      }
      current += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; continue; }
    if (char === "\\" && next !== undefined && /[\s'"\\]/.test(next)) {
      current += next;
      i += 1;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) { words.push(current); current = ""; }
      continue;
    }
    current += char;
  }
  if (current) words.push(current);
  return words;
}

function expandHome(value: string): string {
  if (value === "~") return os.homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return path.join(os.homedir(), value.slice(2));
  return value;
}

interface SshConfigEntry {
  hostName?: string;
  user?: string;
  port?: number;
  identityFiles: string[];
  agent?: string;
}

function sshConfigFor(alias: string): SshConfigEntry {
  const file = path.join(os.homedir(), ".ssh", "config");
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { return { identityFiles: [] }; }
  const sections: { patterns: string[]; lines: string[] }[] = [];
  let current: { patterns: string[]; lines: string[] } | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const host = /^Host\s+(.+)$/i.exec(line);
    if (host) {
      current = { patterns: host[1]!.split(/\s+/).filter(Boolean), lines: [] };
      sections.push(current);
      continue;
    }
    if (/^Match\b/i.test(line)) { current = null; continue; }
    if (current) current.lines.push(line);
  }
  const matches = sections.filter((section) => section.patterns.some((pattern) => {
    const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    return re.test(alias);
  }));
  const merged: Record<string, string[]> = {};
  for (const section of matches) {
    for (const line of section.lines) {
      const match = /^(\S+)(?:\s*=\s*|\s+)(.+)$/.exec(line);
      if (!match) continue;
      const key = match[1]!.toLowerCase();
      (merged[key] ??= []).push(match[2]!.trim());
    }
  }
  const first = (key: string): string | undefined => merged[key]?.[0];
  const port = Number(first("port"));
  const identityFiles = [...new Set((merged.identityfile ?? []).map(expandHome))];
  const agent = first("identityagent");
  return {
    ...(first("hostname") ? { hostName: first("hostname") } : {}),
    ...(first("user") ? { user: first("user") } : {}),
    ...(Number.isInteger(port) && port > 0 && port <= 65535 ? { port } : {}),
    identityFiles,
    ...(agent && agent.toLowerCase() !== "none" && agent !== "SSH_AUTH_SOCK" ? { agent: expandHome(agent) } : {}),
  };
}

export function parseSshCommand(command: string): ParsedSshTarget {
  const words = shellWords(command);
  if (!words.length || words[0] !== "ssh") {
    throw new RemoteError("Remote command must start with ssh, for example: ssh user@host -p 22", 400);
  }
  let port: number | undefined;
  let username: string | undefined;
  let identityFile: string | undefined;
  let target: string | undefined;
  const parsePort = (value: string | undefined): number => {
    const parsed = Number(value);
    if (!value || !Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new RemoteError("Invalid SSH port", 400);
    }
    return parsed;
  };
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (word === "-p") { port = parsePort(words[++i]); continue; }
    if (word.startsWith("-p") && word.length > 2) { port = parsePort(word.slice(2)); continue; }
    if (word === "-l") {
      const value = words[++i];
      if (!value) throw new RemoteError("Missing value for -l", 400);
      username = value;
      continue;
    }
    if (word === "-i") {
      const value = words[++i];
      if (!value) throw new RemoteError("Missing value for -i", 400);
      identityFile = expandHome(value);
      continue;
    }
    if (word === "-o") {
      const raw = words[++i] ?? "";
      let optionName = "";
      let optionValue = "";
      const equals = raw.indexOf("=");
      if (equals >= 0) {
        optionName = raw.slice(0, equals);
        optionValue = raw.slice(equals + 1);
      } else {
        const spaced = /^(\S+)\s+(.+)$/.exec(raw.trim());
        if (spaced) {
          optionName = spaced[1]!;
          optionValue = spaced[2]!.trim();
        } else if (/^(?:port|user|identityfile|proxyjump)$/i.test(raw.trim())) {
          optionName = raw.trim();
          optionValue = (words[++i] ?? "").trim();
        } else {
          continue;
        }
      }
      if (/^port$/i.test(optionName)) port = parsePort(optionValue);
      else if (/^user$/i.test(optionName)) {
        if (!optionValue) throw new RemoteError("Missing value for -o User", 400);
        username = optionValue;
      } else if (/^identityfile$/i.test(optionName)) {
        if (!optionValue) throw new RemoteError("Missing value for -o IdentityFile", 400);
        identityFile = expandHome(optionValue);
      } else if (/^proxyjump$/i.test(optionName) && optionValue && optionValue.toLowerCase() !== "none") {
        throw new RemoteError("ProxyJump is not supported by pi-web remote yet", 400);
      }
      continue;
    }
    if (word === "-J") { throw new RemoteError("ProxyJump is not supported by pi-web remote yet", 400); }
    if (word.startsWith("-")) {
      if (/^-[46AaCfGgKkMNnqsTtVvXxYy]+$/.test(word) && !word.includes("i")) continue;
      throw new RemoteError(`Unsupported ssh option: ${word}`, 400);
    }
    if (!target) target = word;
  }
  if (!target) throw new RemoteError("Missing SSH destination", 400);
  let host = target;
  let targetUser: string | undefined;
  if (host.includes("@")) {
    const at = host.lastIndexOf("@");
    targetUser = host.slice(0, at);
    host = host.slice(at + 1);
  }
  if (host.startsWith("[")) {
    const close = host.indexOf("]");
    if (close > 0) {
      const after = host.slice(close + 1);
      if (after.startsWith(":")) port = port ?? Number(after.slice(1));
      host = host.slice(1, close);
    }
  } else if (host.includes(":") && host.split(":").length === 2) {
    const [h, p] = host.split(":");
    host = h!;
    port = port ?? Number(p);
  }
  const config = sshConfigFor(host);
  const finalHost = config.hostName || host;
  const finalUser = username || targetUser || config.user || process.env.USER || os.userInfo().username;
  const finalPort = port ?? config.port ?? 22;
  if (!finalHost || !finalUser || !Number.isInteger(finalPort) || finalPort < 1 || finalPort > 65535) {
    throw new RemoteError("Invalid SSH host, username, or port", 400);
  }
  const identityFiles = identityFile ? [identityFile] : [
    ...config.identityFiles,
    ...["id_ed25519", "id_ecdsa", "id_rsa"].map((name) => path.join(os.homedir(), ".ssh", name)),
  ].filter((value, index, list) => list.indexOf(value) === index && fs.existsSync(value));
  const agent = identityFile ? undefined : (config.agent || process.env.SSH_AUTH_SOCK);
  return {
    host: finalHost,
    alias: host,
    port: finalPort,
    username: finalUser,
    identityFiles,
    ...(agent ? { agent } : {}),
    label: `${finalUser}@${finalHost}:${finalPort}`,
    command,
  };
}

/** A cached secret serves a reconnect; an abandoned session should not keep it forever. */
const CREDENTIAL_TTL_MS = 30 * 60_000;
/** Caps unbounded growth from many distinct hosts; TTL alone only reclaims entries once they expire. */
const CREDENTIAL_CACHE_MAX_ENTRIES = 500;

type CredentialCache = {
  passwords?: Map<string, string>;
  keyPassphrases?: Map<string, string>;
  /** Expiry per cache entry key; entries from an older cache without one are treated as expired. */
  expiresAt?: Map<string, number>;
};

function credentialCache(): CredentialCache | undefined {
  const cache = (globalThis as Record<string, unknown>).__piHpcCredentialCacheV1;
  return cache && typeof cache === "object" ? cache as CredentialCache : undefined;
}

function credentialId(target: ParsedSshTarget): string {
  return `${target.username}@${target.host}:${target.port}`;
}

function capCredentialEntries(entries: Map<string, string>, expiresAt: Map<string, number>): void {
  while (entries.size > CREDENTIAL_CACHE_MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    entries.delete(oldest);
    expiresAt.delete(oldest);
  }
}

function rememberCredentials(target: ParsedSshTarget, password?: string, passphrase?: string): void {
  if (!password && !passphrase) return;
  let cache = credentialCache();
  if (!cache) {
    cache = { passwords: new Map(), keyPassphrases: new Map(), expiresAt: new Map() };
    (globalThis as Record<string, unknown>).__piHpcCredentialCacheV1 = cache;
  }
  cache.passwords ??= new Map();
  cache.keyPassphrases ??= new Map();
  cache.expiresAt ??= new Map();
  const id = credentialId(target);
  const expiresAt = Date.now() + CREDENTIAL_TTL_MS;
  if (password) {
    cache.passwords.delete(id);
    cache.passwords.set(id, password);
    cache.expiresAt.set(id, expiresAt);
    capCredentialEntries(cache.passwords, cache.expiresAt);
  }
  if (passphrase) {
    for (const identityFile of target.identityFiles) {
      const key = `${id}|${identityFile}`;
      cache.keyPassphrases.delete(key);
      cache.keyPassphrases.set(key, passphrase);
      cache.expiresAt.set(key, expiresAt);
    }
    capCredentialEntries(cache.keyPassphrases, cache.expiresAt);
  }
}

function readCredential(cache: CredentialCache, entries: Map<string, string> | undefined, key: string): string | undefined {
  if ((cache.expiresAt?.get(key) ?? 0) <= Date.now()) {
    entries?.delete(key);
    cache.expiresAt?.delete(key);
    return undefined;
  }
  return entries?.get(key);
}

function cachedPassword(target: ParsedSshTarget): string | undefined {
  const cache = credentialCache();
  if (!cache) return undefined;
  const id = credentialId(target);
  return readCredential(cache, cache.passwords, id)
    ?? readCredential(cache, cache.passwords, `${target.username}@${target.host}:22`);
}

function cachedPassphrase(target: ParsedSshTarget, identityPath: string): string | undefined {
  const cache = credentialCache();
  if (!cache) return undefined;
  return readCredential(cache, cache.keyPassphrases, `${credentialId(target)}|${identityPath}`);
}

function forgetCredentials(target: ParsedSshTarget): void {
  const cache = credentialCache();
  if (!cache) return;
  const id = credentialId(target);
  for (const key of [id, `${target.username}@${target.host}:22`]) {
    cache.passwords?.delete(key);
    cache.expiresAt?.delete(key);
  }
  for (const identityFile of target.identityFiles) {
    const key = `${id}|${identityFile}`;
    cache.keyPassphrases?.delete(key);
    cache.expiresAt?.delete(key);
  }
}

function knownHostsFile(): string {
  return path.join(os.homedir(), ".ssh", "known_hosts");
}

function hostKeyType(blob: Buffer): string | null {
  if (blob.length < 4) return null;
  const length = blob.readUInt32BE(0);
  if (length <= 0 || 4 + length > blob.length) return null;
  return blob.subarray(4, 4 + length).toString("utf8");
}

function hostKeyFingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

function matchesHostPattern(pattern: string, hostname: string): boolean {
  const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
  return re.test(hostname);
}

function knownHostsFieldMatches(field: string, hostname: string): boolean {
  if (field.startsWith("|1|")) {
    // OpenSSH hashed host entry: |1|salt|hash, hash = HMAC-SHA1(salt, hostname).
    const [, , salt, hash] = field.split("|");
    if (!salt || !hash) return false;
    return createHmac("sha1", Buffer.from(salt, "base64")).update(hostname).digest("base64") === hash;
  }
  let matched = false;
  for (const part of field.split(",")) {
    const negated = part.startsWith("!");
    const pattern = negated ? part.slice(1) : part;
    if (!pattern || !matchesHostPattern(pattern, hostname)) continue;
    if (negated) return false;
    matched = true;
  }
  return matched;
}

function knownHostNames(target: ParsedSshTarget): string[] {
  const hosts = [target.host, ...(target.alias && target.alias !== target.host ? [target.alias] : [])];
  return hosts.map((host) => (target.port === 22 ? host : `[${host}]:${target.port}`));
}

/**
 * Checks the presented host key against ~/.ssh/known_hosts (plain and OpenSSH
 * hashed entries). A host with recorded keys none of which match is refused,
 * as is a key marked `@revoked`; a host with no entry at all is unknown.
 */
function verifyKnownHostKey(target: ParsedSshTarget, blob: Buffer): { verdict: "match" | "mismatch" | "unknown"; fingerprint: string } {
  const fingerprint = hostKeyFingerprint(blob);
  let text: string;
  try {
    text = fs.readFileSync(knownHostsFile(), "utf8");
  } catch {
    return { verdict: "unknown", fingerprint };
  }
  const names = knownHostNames(target);
  const type = hostKeyType(blob);
  let sawHost = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const fields = line.split(/\s+/);
    let offset = 0;
    let revoked = false;
    if (fields[0]?.startsWith("@")) {
      // Certificates (@cert-authority) are not verified here.
      if (fields[0].toLowerCase() !== "@revoked") continue;
      revoked = true;
      offset = 1;
    }
    const hostField = fields[offset];
    const recordedType = fields[offset + 1];
    const recordedKey = fields[offset + 2];
    if (!hostField || !recordedType || !recordedKey) continue;
    if (!names.some((name) => knownHostsFieldMatches(hostField, name))) continue;
    const same = recordedType === type && Buffer.from(recordedKey, "base64").equals(blob);
    if (revoked) {
      if (same) return { verdict: "mismatch", fingerprint };
      continue;
    }
    sawHost = true;
    if (same) return { verdict: "match", fingerprint };
  }
  return { verdict: sawHost ? "mismatch" : "unknown", fingerprint };
}

function recordKnownHostKey(target: ParsedSshTarget, blob: Buffer): void {
  const type = hostKeyType(blob);
  if (!type) return;
  const typedHost = target.alias || target.host;
  const name = target.port === 22 ? typedHost : `[${typedHost}]:${target.port}`;
  const file = knownHostsFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    const prefix = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    fs.appendFileSync(file, `${prefix}${name} ${type} ${blob.toString("base64")}\n`, { mode: 0o600 });
  } catch {
    // Best effort: an unwritable known_hosts cannot pin the host.
  }
}

function connectWithConfig(config: ConnectConfig): Promise<Client> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      client.end();
      reject(new RemoteError("SSH connection timed out", 504));
    }, TIMEOUT_MS);
    const done = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.removeAllListeners("ready");
      // Keep an error sink for late socket errors; RemoteClient installs its
      // own state listener once the connection is handed over.
      client.on("error", () => {});
      if (error) reject(error);
      else resolve(client);
    };
    client.once("ready", () => done());
    client.once("error", (error) => done(error));
    try {
      client.connect({ ...config, readyTimeout: TIMEOUT_MS, keepaliveInterval: 15_000, keepaliveCountMax: 3 });
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function connectTarget(target: ParsedSshTarget, password?: string, passphrase?: string): Promise<{ client: Client; trustedHostKey?: string }> {
  let hostKeyRejection: string | null = null;
  let trustedHostKey: string | undefined;
  const hostVerifier = (key: Buffer | string): boolean => {
    // ssh2 passes the raw host key blob unless `hostHash` is set.
    const blob = Buffer.isBuffer(key) ? key : Buffer.from(key, "hex");
    const { verdict, fingerprint } = verifyKnownHostKey(target, blob);
    if (verdict === "match") return true;
    if (verdict === "mismatch") {
      hostKeyRejection = `SSH host key verification failed for ${target.label}: the key presented (${fingerprint}) does not match ~/.ssh/known_hosts. Refusing to connect.`;
      return false;
    }
    recordKnownHostKey(target, blob);
    trustedHostKey = fingerprint;
    return true;
  };
  const base: ConnectConfig = {
    host: target.host,
    port: target.port,
    username: target.username,
    tryKeyboard: false,
    hostVerifier,
  };
  const attempts: { label: string; config: ConnectConfig }[] = [];
  if (target.agent) attempts.push({ label: "ssh-agent", config: { ...base, agent: target.agent } });
  for (const identityFile of target.identityFiles) {
    try {
      const privateKey = fs.readFileSync(identityFile);
      const keyPassphrase = passphrase ?? cachedPassphrase(target, identityFile);
      attempts.push({
        label: `key ${identityFile}`,
        config: { ...base, privateKey, ...(keyPassphrase ? { passphrase: keyPassphrase } : {}) },
      });
    } catch {
      // Missing or unreadable key; other auth methods may work.
    }
  }
  const secret = password ?? cachedPassword(target);
  if (secret) attempts.push({ label: "password", config: { ...base, password: secret } });
  if (!attempts.length) {
    throw new RemoteError(`No SSH credentials available for ${target.label}. Add an SSH key, start ssh-agent, or reconnect with a password.`, 401);
  }
  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      const client = await connectWithConfig(attempt.config);
      if (attempt.label === "password") rememberCredentials(target, password, passphrase);
      else rememberCredentials(target, undefined, passphrase);
      return { client, trustedHostKey };
    } catch (error) {
      if (hostKeyRejection) break;
      lastError = error;
    }
  }
  if (hostKeyRejection) throw new RemoteError(hostKeyRejection, 502);
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new RemoteError(`SSH authentication failed for ${target.label} (${message}). Provide a password or configure a key.`, 401);
}

function sftpCall<T>(sftp: SFTPWrapper, method: string, ...args: unknown[]): Promise<T> {
  return new Promise((resolve, reject) => {
    const fn = (sftp as unknown as Record<string, (...params: unknown[]) => void>)[method];
    if (typeof fn !== "function") { reject(new Error(`SFTP method unavailable: ${method}`)); return; }
    fn.call(sftp, ...args, (error: Error | null | undefined, result: T) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

export interface RemoteStat {
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
  isFile: boolean;
  isSymbolicLink: boolean;
  mode: number;
}

export interface RemoteDirEntry {
  name: string;
  stat: RemoteStat;
}

function wrapStat(attrs: { size?: number; mtime?: number; mode?: number }): RemoteStat {
  const mode = attrs.mode ?? 0;
  // ssh2 exposes POSIX mode bits (S_IFMT) in attrs.mode.
  const type = mode & 0o170000;
  const isDirectory = type === 0o040000;
  const isSymbolicLink = type === 0o120000;
  const isFile = type === 0o100000;
  return {
    size: attrs.size ?? 0,
    mtimeMs: (attrs.mtime ?? 0) * 1000,
    isDirectory,
    isFile,
    isSymbolicLink,
    mode,
  };
}

export class RemoteClient {
  readonly target: ParsedSshTarget;
  readonly client: Client;
  private sftpPromise: Promise<SFTPWrapper> | null = null;
  private connected = true;
  private closed = false;
  private disconnectHandler?: () => void;

  constructor(target: ParsedSshTarget, client: Client) {
    this.target = target;
    this.client = client;
    client.on("close", () => { this.sftpPromise = null; this.markDisconnected(); });
    client.on("end", () => { this.sftpPromise = null; this.markDisconnected(); });
    client.on("error", () => { this.sftpPromise = null; this.markDisconnected(); });
  }

  onDisconnect(handler: () => void): void {
    this.disconnectHandler = handler;
  }

  isAlive(): boolean {
    return this.connected && !this.closed;
  }

  private markDisconnected(): void {
    if (!this.connected) return;
    this.connected = false;
    if (this.closed) return;
    try { this.disconnectHandler?.(); } catch { /* listener failed */ }
  }

  async sftp(): Promise<SFTPWrapper> {
    if (!this.isAlive()) throw new RemoteError("Remote is disconnected", 409);
    if (!this.sftpPromise) {
      this.sftpPromise = new Promise((resolve, reject) => {
        this.client.sftp((error, sftp) => error ? reject(error) : resolve(sftp));
      });
    }
    try {
      return await this.sftpPromise;
    } catch (error) {
      this.sftpPromise = null;
      throw error;
    }
  }

  async stat(filePath: string): Promise<RemoteStat> {
    const sftp = await this.sftp();
    try {
      const attrs = await sftpCall<{ size?: number; mtime?: number; mode?: number }>(sftp, "stat", filePath);
      return wrapStat(attrs);
    } catch (error) {
      const code = (error as { code?: number }).code;
      if (code === 2) throw new RemoteError("Not found", 404);
      throw error;
    }
  }

  async lstat(filePath: string): Promise<RemoteStat> {
    const sftp = await this.sftp();
    const attrs = await sftpCall<{ size?: number; mtime?: number; mode?: number }>(sftp, "lstat", filePath);
    return wrapStat(attrs);
  }

  async readdir(dirPath: string): Promise<RemoteDirEntry[]> {
    const sftp = await this.sftp();
    const list = await sftpCall<{ filename: string; attrs: { size?: number; mtime?: number; mode?: number } }[]>(sftp, "readdir", dirPath);
    return list.map((item) => ({ name: item.filename, stat: wrapStat(item.attrs) }));
  }

  async readFile(filePath: string, maxBytes?: number): Promise<Buffer> {
    const sftp = await this.sftp();
    const info = await this.stat(filePath);
    if (maxBytes !== undefined && info.size > maxBytes) {
      throw new RemoteError(`File is too large (${info.size} bytes)`, 413);
    }
    return sftpCall<Buffer>(sftp, "readFile", filePath);
  }

  async readRange(filePath: string, offset: number, length: number): Promise<{ buffer: Buffer; eof: boolean; stat: RemoteStat }> {
    const sftp = await this.sftp();
    const stat = await this.stat(filePath);
    const remaining = Math.max(0, stat.size - offset);
    const readLength = Math.min(length, remaining);
    if (readLength <= 0) return { buffer: Buffer.alloc(0), eof: true, stat };
    const buffer = Buffer.alloc(readLength);
    const handle = await sftpCall<Buffer>(sftp, "open", filePath, "r");
    try {
      let total = 0;
      while (total < readLength) {
        const chunk = await sftpCall<number>(sftp, "read", handle, buffer, total, readLength - total, offset + total);
        if (!chunk) break;
        total += chunk;
      }
      return { buffer: total === readLength ? buffer : buffer.subarray(0, total), eof: offset + total >= stat.size, stat };
    } finally {
      await sftpCall<void>(sftp, "close", handle).catch(() => {});
    }
  }

  async writeFile(filePath: string, content: string | Buffer): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "writeFile", filePath, content);
  }

  async mkdir(dirPath: string): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "mkdir", dirPath);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "rename", oldPath, newPath);
  }

  async unlink(filePath: string): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "unlink", filePath);
  }

  async rmdir(dirPath: string): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "rmdir", dirPath);
  }

  async realpath(filePath: string): Promise<string> {
    const sftp = await this.sftp();
    return sftpCall<string>(sftp, "realpath", filePath);
  }

  async chmod(filePath: string, mode: number): Promise<void> {
    const sftp = await this.sftp();
    await sftpCall<void>(sftp, "chmod", filePath, mode);
  }

  async openReadStream(filePath: string, start: number, end: number): Promise<Readable> {
    const sftp = await this.sftp();
    return sftp.createReadStream(filePath, { start, end });
  }

  exec(command: string, options: {
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onData?: (chunk: Buffer) => void;
    captureOutput?: boolean;
    maxOutputBytes?: number;
  } = {}): Promise<{ output: string; exitCode: number | null }> {
    const captureOutput = options.captureOutput ?? true;
    const maxOutputBytes = options.maxOutputBytes ?? REMOTE_EXEC_MAX_OUTPUT_BYTES;
    return new Promise((resolve, reject) => {
      const full = options.cwd ? `cd -- ${shellQuote(options.cwd)} && ${command}` : command;
      this.client.exec(full, { pty: false }, (error, stream) => {
        if (error) { reject(error); return; }
        const stdoutChunks: Buffer[] = [];
        const stderrChunks: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        const finish = (exitCode: number | null, failure?: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (failure) reject(failure);
          else {
            const output = Buffer.concat(stdoutChunks).toString("utf8");
            const stderr = Buffer.concat(stderrChunks).toString("utf8");
            resolve({ output: output || stderr, exitCode });
          }
        };
        const timer = options.timeoutMs ? setTimeout(() => {
          stream.close();
          finish(null, new RemoteError("Remote command timed out", 504));
        }, options.timeoutMs) : null;
        const onAbort = () => { stream.close(); finish(null, new RemoteError("Remote command aborted", 499)); };
        const cleanup = () => {
          if (timer) clearTimeout(timer);
          options.signal?.removeEventListener("abort", onAbort);
        };
        options.signal?.addEventListener("abort", onAbort, { once: true });
        const append = (chunk: Buffer, target: Buffer[], kind: "stdout" | "stderr") => {
          if (options.onData) {
            try { options.onData(chunk); } catch { /* listener failed */ }
          }
          if (!captureOutput) return;
          if (kind === "stdout") {
            stdoutBytes += chunk.length;
            if (stdoutBytes > maxOutputBytes) {
              stream.close();
              finish(null, new RemoteError("Remote command output too large", 413));
              return;
            }
          } else {
            stderrBytes += chunk.length;
            if (stderrBytes > maxOutputBytes) {
              stream.close();
              finish(null, new RemoteError("Remote command output too large", 413));
              return;
            }
          }
          target.push(chunk);
        };
        stream.on("data", (chunk: Buffer) => append(chunk, stdoutChunks, "stdout"));
        stream.stderr.on("data", (chunk: Buffer) => append(chunk, stderrChunks, "stderr"));
        stream.on("close", (code: number | null) => finish(code ?? 0));
        stream.on("error", (streamError: Error) => finish(1, streamError));
      });
    });
  }

  openShell(cwd: string, cols: number, rows: number): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      const command = `cd -- ${shellQuote(cwd)} && exec "\${SHELL:-/bin/sh}" -l`;
      this.client.exec(command, { pty: { term: "xterm-256color", cols, rows, width: 0, height: 0 } }, (error, stream) => {
        if (error) reject(error);
        else resolve(stream);
      });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.sftpPromise = null;
    try { this.client.end(); } catch { /* ignore */ }
    try { this.client.destroy(); } catch { /* ignore */ }
  }
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function runtimeMap(): Map<string, RemoteRuntime> {
  if (!globalThis.__piWebRemoteSessions) globalThis.__piWebRemoteSessions = new Map();
  return globalThis.__piWebRemoteSessions;
}

function wireDisconnectHandler(key: string, runtime: RemoteRuntime): void {
  runtime.client.onDisconnect(() => {
    if (runtimeMap().get(key) === runtime) {
      for (const [mapKey, mapRuntime] of [...runtimeMap().entries()]) {
        if (mapRuntime === runtime) runtimeMap().delete(mapKey);
      }
    }
    runtime.state = { ...runtime.state, connected: false };
    void saveRemoteState(key, runtime.state).catch(() => { /* best effort */ });
  });
}

function connectChains(): Map<string, Promise<unknown>> {
  return globalThis.__piWebRemoteConnects ??= new Map();
}

/**
 * Runs one connect per workspace key at a time. Concurrent connects would each
 * finish with its own SSH client and only the last one would be tracked as
 * `previous`, leaking the others' connections.
 */
function serializedConnect<T>(key: string, task: () => Promise<T>): Promise<T> {
  const chains = connectChains();
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
  const settled = run.catch(() => {});
  chains.set(key, settled);
  void settled.then(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return run;
}

export async function connectRemote(sessionId: string, options: {
  command?: string;
  cwd?: string;
  password?: string;
  passphrase?: string;
}): Promise<RemoteState> {
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  return serializedConnect(key, () => connectRemoteOnce(sessionId, key, options));
}

async function connectRemoteOnce(sessionId: string, key: string, options: {
  command?: string;
  cwd?: string;
  password?: string;
  passphrase?: string;
}): Promise<RemoteState> {
  const existing = getStoredRemoteState(key) ?? await getRemoteState(sessionId);
  const command = options.command?.trim() || existing?.command?.trim();
  if (!command) throw new RemoteError("Missing SSH command", 400);
  const target = parseSshCommand(command);
  const cwd = (options.cwd || existing?.cwd || "~").trim();
  const { client, trustedHostKey } = await connectTarget(target, options.password, options.passphrase);
  const remote = new RemoteClient(target, client);
  const probe = await remote.exec("uname -s", { timeoutMs: 5000 }).catch(() => null);
  const systemName = probe?.output.trim() ?? "";
  if (!probe || probe.exitCode !== 0 || /^(windows|mingw|msys|cygwin)/i.test(systemName)) {
    remote.close();
    throw new RemoteError("Remote host must run Linux or macOS (POSIX)", 400);
  }
  let resolvedCwd: string;
  if (cwd === "~") {
    resolvedCwd = await remote.exec("pwd", { cwd: undefined }).then((result) => result.output.trim()).catch(() => "/");
  } else {
    const normalized = path.posix.normalize(cwd.replace(/\\/g, "/"));
    if (!normalized.startsWith("/")) {
      remote.close();
      throw new RemoteError("cwd must be an absolute path", 400);
    }
    const dirStat = await remote.stat(normalized).catch(() => null);
    if (!dirStat?.isDirectory) {
      remote.close();
      throw new RemoteError("cwd not found", 400);
    }
    resolvedCwd = normalized;
  }
  const state: RemoteState = {
    version: 1,
    connected: true,
    command,
    cwd: resolvedCwd,
    host: target.host,
    port: target.port,
    username: target.username,
    label: target.label,
    ...(trustedHostKey ? { trustedHostKey } : {}),
  };
  const runtime: RemoteRuntime = { state, client: remote };
  const previous = runtimeMap().get(key);
  const previousAlias = key !== sessionId ? runtimeMap().get(sessionId) : undefined;
  runtimeMap().delete(key);
  if (key !== sessionId) runtimeMap().delete(sessionId);
  if (previous) previous.client.close();
  if (previousAlias && previousAlias !== previous) previousAlias.client.close();
  runtimeMap().set(key, runtime);
  wireDisconnectHandler(key, runtime);
  await saveRemoteState(key, state);
  return state;
}

export async function setRemoteCwd(sessionId: string, requestedCwd: string): Promise<RemoteState> {
  const runtime = await getRemoteRuntime(sessionId);
  if (!runtime) throw new RemoteError("Remote is disconnected", 409);
  const cwd = path.posix.normalize(requestedCwd.replace(/\\/g, "/"));
  if (!cwd.startsWith("/")) throw new RemoteError("cwd must be an absolute path", 400);
  const stat = await runtime.client.stat(cwd).catch(() => null);
  if (!stat?.isDirectory) throw new RemoteError("cwd not found", 400);
  runtime.state = { ...runtime.state, cwd };
  await saveRemoteState(sessionId, runtime.state);
  return runtime.state;
}

export async function disconnectRemote(sessionId: string): Promise<RemoteState | null> {
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  const toClose: RemoteRuntime[] = [];
  for (const runtimeKey of new Set([key, sessionId])) {
    const runtime = runtimeMap().get(runtimeKey);
    if (runtime) {
      runtimeMap().delete(runtimeKey);
      toClose.push(runtime);
    }
  }
  for (const runtime of toClose) runtime.client.close();
  const state = getStoredRemoteState(key) ?? await getRemoteState(sessionId);
  const commands = new Set([
    ...(state?.command ? [state.command] : []),
    ...toClose.flatMap((runtime) => runtime.state.command ? [runtime.state.command] : []),
  ]);
  for (const command of commands) {
    try {
      forgetCredentials(parseSshCommand(command));
    } catch {
      // Not a valid command: nothing is cached under it.
    }
  }
  if (!state) return null;
  const next: RemoteState = { ...state, connected: false };
  await saveRemoteState(key, next);
  return next;
}

export async function getRemoteRuntime(sessionId: string): Promise<RemoteRuntime | null> {
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  const cached = runtimeMap().get(key) ?? runtimeMap().get(sessionId);
  if (cached) {
    if (!cached.client.isAlive()) {
      runtimeMap().delete(key);
      if (key !== sessionId) runtimeMap().delete(sessionId);
      const next: RemoteState = { ...cached.state, connected: false };
      await saveRemoteState(key, next).catch(() => { /* best effort */ });
      return null;
    }
    if (key !== sessionId) moveRuntime(sessionId, key);
    return runtimeMap().get(key) ?? cached;
  }
  return serializedConnect(key, async () => {
    const existing = runtimeMap().get(key) ?? runtimeMap().get(sessionId);
    if (existing?.client.isAlive()) return existing;
    const state = await getRemoteState(sessionId);
    if (!state) return null;
    if (!state.connected || !state.command) return null;
    const target = parseSshCommand(state.command);
    const { client } = await connectTarget(target);
    const remote = new RemoteClient(target, client);
    const runtime: RemoteRuntime = { state, client: remote };
    if (existing) existing.client.close();
    runtimeMap().set(key, runtime);
    wireDisconnectHandler(key, runtime);
    if (key !== sessionId) runtimeMap().delete(sessionId);
    return runtime;
  });
}

export async function getRemoteStateWithStatus(sessionId: string | null | undefined): Promise<{
  configured: boolean;
  connected: boolean;
  state: RemoteState | null;
}> {
  if (!sessionId) return { configured: false, connected: false, state: null };
  const key = (await remoteStateKey(sessionId)) ?? sessionId;
  const state = await getRemoteState(sessionId);
  const cached = runtimeMap().get(key) ?? runtimeMap().get(sessionId);
  const alive = Boolean(cached && cached.client.isAlive());
  return {
    configured: Boolean(state),
    connected: Boolean(alive && state?.connected),
    state: state ? { ...state, connected: Boolean(alive && state.connected) } : null,
  };
}

export function closeAllRemoteSessions(): void {
  const runtimes = [...runtimeMap().values()];
  runtimeMap().clear();
  for (const runtime of runtimes) runtime.client.close();
}

/** Exposed only so a unit test can exercise the credential cache's eviction without a real SSH connection. */
export const __testing = { rememberCredentials, cachedPassword, cachedPassphrase, credentialCache, CREDENTIAL_CACHE_MAX_ENTRIES };
