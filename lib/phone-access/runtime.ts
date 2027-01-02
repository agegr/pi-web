// Phone access: runs EasyTier's easytier-core next to the server, which carries
// a phone's connection to Pi Web on 127.0.0.1, and the gate that the Pi Web app
// enters by. Never without the web password: what comes through the tunnel
// arrives from 127.0.0.1, as this computer's own browser does.
//
// One Pi Web at a time has it, by a lock next to the key file: two would take
// the same address in the network, and the gate's port from each other.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { Writable } from "node:stream";

import { isProcessAlive, isRecordProcess, readProcessCommand } from "../../bin/run-records.js";
import { writePrivateFileAtomicSync } from "../atomic-file";
import { answersOnLoopback } from "../bind-address";
import { webSessionCookie } from "../web-auth";
import { currentWebPassword, holdWebPassword } from "../web-password";
import { EASYTIER_VERSION, cancelEasyTierDownload, downloadEasyTier, easyTierCore, easyTierStatus, isOutdatedEasyTier, removeOtherEasyTiers } from "./easytier";
import { startGate, type Gate } from "./gate";
import { LoginCode, loginServer } from "./login";
import { COMPUTER_ADDRESS, DEFAULT_NODES, computerConfig, coreArguments, isPhoneAccessEnabled, loadNetwork, newKey, nodeAt, nodesOf, parseNodes, phoneCode, phoneConfig, phoneNetworkFile, phoneSettings, saveNetwork, withNodes, type PhoneNetwork } from "./network";
import { members } from "./peers";
import { qrCode } from "./qr";
import { ANDROID_APP_URL, type PhoneAccessCode, type PhoneAccessState, type PhoneAccessStatus } from "./types";

const RETRY_MS = [1_000, 5_000, 30_000];
/** easytier-core that ran this long had no trouble to start. */
const STEADY_MS = 60_000;
/** How long the first connection to a node may take before Settings says it fails. */
const NODE_GRACE_MS = 15_000;
/** After a failed download of a newer EasyTier. The first is soon: at a computer's start the network may not be there yet. */
const UPDATE_RETRY_MS = [60_000, 600_000, 6 * 3_600_000];
/** How often a server whose switch is on looks for what keeps it from running, or for a switch turned off elsewhere. */
const LOOK_MS = 5_000;

/**
 * Runs easytier-core so that it ends with the server, SIGKILL included: the
 * kernel then closes the server's end of descriptor 3, and the shell, which
 * waits there, ends the program. Left behind it would lead phones to the next
 * server on the port, which may ask for no password. The first line says its
 * pid. Windows needs none of this: there a child ends with its parent (libuv's
 * job).
 */
const WATCHED = `exec 4<&0
"$0" "$@" <&4 3<&- 4<&- &
core=$!
echo "pid $core"
(read -r _ <&3; kill $core; sleep 2; kill -9 $core) >/dev/null 2>&1 4<&- &
watch=$!
exec 3<&- 4<&- 2>/dev/null
wait $core
code=$?
kill $watch 2>/dev/null
exit $code`;

export class PhoneAccessError extends Error {
  constructor(readonly reason: "password-required" | "easytier-required" | "bad-nodes" | "unavailable" | "elsewhere" | "failed", message: string) {
    super(message);
  }
}

interface Lock {
  pid: number;
  port: number;
  corePid?: number;
}

interface Running {
  network: PhoneNetwork;
  webPort: number;
  gate: Gate;
  loginCode: LoginCode;
  /** What phones with the Pi Web app call themselves, by their address: EasyTier would tell the nodes too. */
  phoneNames: Map<string, string>;
  /** Null while easytier-core is not there: on its way, or between two attempts. */
  child: ChildProcess | null;
  /** Its management port. */
  corePort: number;
  starting: boolean;
  since: number;
  failures: number;
  retry?: NodeJS.Timeout;
  error: string | null;
  /** A newer EasyTier is being downloaded. */
  updating: boolean;
  updateRetry?: NodeJS.Timeout;
}

/** As the user knows it: a Mac's host name can be one the router gave it. */
function computerName(): string {
  if (process.platform === "darwin") {
    try {
      return execFileSync("/usr/sbin/scutil", ["--get", "ComputerName"], { encoding: "utf8", timeout: 2_000, stdio: ["ignore", "pipe", "ignore"] });
    } catch {}
  }
  return hostname() || "Pi Web";
}

export class PhoneAccess {
  #file: string;
  #isServer: (pid: number, port: number) => boolean;
  #lookMs: number;
  #running: Running | null = null;
  /** One change at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  #look: NodeJS.Timeout | undefined;
  /** What kept it from starting, when it is not something status() sees by itself. */
  #error: string | null = null;
  #ended = false;
  #locked = false;
  #computer: string | undefined;
  /** The other server, once it is known to be one: Windows has to start a program to tell, and the lock is looked at every few seconds. */
  #other: number | null = null;

  constructor({ file = phoneNetworkFile(), isServer = isOtherServer, lookMs = LOOK_MS } = {}) {
    this.#file = file;
    this.#lookMs = lookMs;
    this.#isServer = isServer;
    // What is still there then: descriptor 3 ends easytier-core by itself.
    process.once("exit", () => this.#close());
  }

  #enqueue<T>(change: () => Promise<T> | T): Promise<T> {
    const next = this.#queue.then(change);
    this.#queue = next.catch(() => {});
    return next;
  }

  /** At the server's start: takes up what the switch says. Ends a leftover of a server that was killed either way. */
  resume(): Promise<void> {
    return this.#enqueue(async () => {
      this.#owner();
      if (isPhoneAccessEnabled(this.#file)) await this.#start();
    });
  }

  enable(): Promise<void> {
    return this.#enqueue(async () => {
      if (!answersOnLoopback()) throw new PhoneAccessError("unavailable", "Pi Web does not listen on 127.0.0.1");
      if (!currentWebPassword()) throw new PhoneAccessError("password-required", "Phone access needs a password");
      if (!easyTierCore()) throw new PhoneAccessError("easytier-required", "EasyTier is missing");
      this.#save({ ...loadNetwork(this.#file), enabled: true });
      await this.#start();
      if (this.#error) throw new PhoneAccessError("failed", this.#error);
    });
  }

  disable(): Promise<void> {
    return this.#enqueue(() => {
      // Another server that has it sees this within seconds.
      this.#save({ ...loadNetwork(this.#file), enabled: false });
      this.#stop();
    });
  }

  newKey(): Promise<void> {
    // No phone gets in with the old key, so none has to be found.
    return this.#change((network) => ({ ...network, ...newKey(), formerNodes: {} }));
  }

  changeNodes(text: string): Promise<void> {
    const nodes = parseNodes(text);
    if (!nodes) return Promise.reject(new PhoneAccessError("bad-nodes", "Not addresses of nodes"));
    // Kept only when the user's own, so a later default reaches everyone else.
    return this.#change((network) => withNodes(network, nodes.join() === DEFAULT_NODES.join() ? null : nodes));
  }

  #change(change: (network: PhoneNetwork) => PhoneNetwork): Promise<void> {
    return this.#enqueue(() => {
      if (!this.#running) throw new PhoneAccessError("elsewhere", "Phone access does not run here");
      // Saved first: a change that cannot be kept must not reach a code.
      const changed = change(this.#running.network);
      this.#save(changed);
      this.#running.network = changed;
      this.#restartCore(this.#running);
    });
  }

  #save(network: PhoneNetwork): void {
    try {
      saveNetwork(this.#file, network);
    } catch (error) {
      throw new PhoneAccessError("failed", (error as Error).message);
    }
  }

  /** For the server's end. The switch stays. */
  end(): void {
    this.#ended = true;
    this.#stop();
  }

  // MARK: The lock

  get #lock(): string {
    return `${this.#file}.lock`;
  }

  /** The other running server that has phone access. What a dead one left is cleared away. */
  #owner(): Lock | null {
    let lock: Lock;
    try {
      lock = JSON.parse(readFileSync(this.#lock, "utf8"));
    } catch (error) {
      if (error instanceof SyntaxError) rmSync(this.#lock, { force: true });
      return null;
    }
    // In a container the next server often gets the last one's pid.
    if (lock.pid === process.pid && this.#locked) return null;
    if (lock.pid !== process.pid && isProcessAlive(lock.pid) && (lock.pid === this.#other || this.#isServer(lock.pid, lock.port))) {
      this.#other = lock.pid;
      return lock;
    }
    this.#other = null;
    if (lock.corePid && /easytier-core/.test(readProcessCommand(lock.corePid) ?? "")) {
      try { process.kill(lock.corePid, "SIGKILL"); } catch {}
    }
    rmSync(this.#lock, { force: true });
    return null;
  }

  #takeLock(port: number): boolean {
    if (this.#owner()) return false;
    try {
      mkdirSync(dirname(this.#lock), { recursive: true });
      writeFileSync(this.#lock, JSON.stringify({ pid: process.pid, port }), { flag: "wx", mode: 0o600 });
      this.#locked = true;
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  }

  // MARK: Start and stop

  /** From when this server sees the switch on, whoever turned it. */
  #keepLooking(): void {
    if (!this.#ended) this.#look ??= setInterval(() => void this.#enqueue(() => this.#lookAgain()), this.#lookMs).unref();
  }

  async #start(): Promise<void> {
    if (this.#ended) return;
    this.#keepLooking();
    if (this.#running || !currentWebPassword() || !easyTierCore() || !answersOnLoopback()) return;
    // Next.js sets it to the port it listens on.
    const webPort = Number(process.env.PORT);
    try {
      if (!this.#takeLock(webPort)) return;
      const network = loadNetwork(this.#file);
      const loginCode = new LoginCode();
      const phoneNames = new Map<string, string>();
      this.#computer ??= computerName();
      const login = loginServer({
        code: loginCode,
        log: (line) => console.log(`[phone-access] ${line}`),
        signIn: () => {
          const { name, value, maxAge } = webSessionCookie(currentWebPassword()!.value, false);
          return [`${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=lax`];
        },
        settings: ({ address, name }) => {
          if (typeof address === "string" && /^10\.177\.\d{1,3}\.\d{1,3}$/.test(address) && typeof name === "string") {
            // Each connection has an address of its own.
            phoneNames.delete(address);
            phoneNames.set(address, name.slice(0, 40));
            if (phoneNames.size > 100) phoneNames.delete(phoneNames.keys().next().value!);
          }
          return phoneSettings(this.#running?.network ?? network, this.#computer!);
        },
      });
      const gate = await startGate({ key: network.gateKey, port: network.gatePort, webPort, login });
      if (gate.port !== network.gatePort) {
        if (network.gatePort) console.warn(`[phone-access] port ${network.gatePort} is taken: phones have to scan the code again`);
        network.gatePort = gate.port;
        saveNetwork(this.#file, network);
      }
      const running: Running = { network, webPort, gate, loginCode, phoneNames, child: null, corePort: 0, starting: false, since: Date.now(), failures: 0, error: null, updating: false };
      this.#running = running;
      this.#error = null;
      holdWebPassword(true);
      await this.#startCore(running);
      void this.#updateCore(running);
    } catch (error) {
      this.#error = (error as Error).message;
      console.warn(`[phone-access] ${this.#error}`);
      this.#stop(true);
    }
  }

  #stop(lookAgain = false): void {
    if (!lookAgain) {
      clearInterval(this.#look);
      this.#look = undefined;
      this.#other = null;
      this.#error = null;
    }
    this.#close();
  }

  #close(): void {
    const running = this.#running;
    this.#running = null;
    holdWebPassword(false);
    if (running) {
      clearTimeout(running.retry);
      clearTimeout(running.updateRetry);
      if (running.updating) cancelEasyTierDownload();
      running.gate.close();
      const { child } = running;
      running.child = null;  // Its end is no news.
      if (child) endCore(child);
    }
    if (this.#locked) rmSync(this.#lock, { force: true });
    this.#locked = false;
  }

  async #lookAgain(): Promise<void> {
    if (!isPhoneAccessEnabled(this.#file)) this.#stop();
    else if (!this.#running) await this.#start();
  }

  // MARK: easytier-core

  async #startCore(running: Running): Promise<void> {
    running.starting = true;
    const { port, args } = await coreArguments();
    const core = easyTierCore();
    running.starting = false;
    if (this.#running !== running) return;
    running.since = Date.now();
    running.corePort = port;
    if (!core) {
      running.error = "easytier-core is gone";
      return;
    }
    removeOtherEasyTiers(core);
    // easytier-core reads ET_* variables over its configuration.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ET_|PI_WEB_)/i.test(name))) as NodeJS.ProcessEnv;
    const child = process.platform === "win32"
      ? spawn(core, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      : spawn("/bin/sh", ["-c", WATCHED, core, ...args], { env, stdio: ["pipe", "pipe", "pipe", "pipe"] });
    running.child = child;
    let last = "";
    for (const stream of [child.stdout!, child.stderr!]) {
      createInterface({ input: stream }).on("line", (line) => {
        const pid = /^pid (\d+)$/.exec(line)?.[1];
        if (pid && this.#running === running) writePrivateFileAtomicSync(this.#lock, JSON.stringify({ pid: process.pid, port: running.webPort, corePid: Number(pid) }));
        else if (line.trim()) last = line.trim();
      });
    }
    let ended = false;
    const end = (why: string) => {
      if (ended) return;
      ended = true;
      if (running.child !== child) return;
      running.child = null;
      running.error = last || why;
      console.warn(`[phone-access] easytier-core ended (${why})${last ? `: ${last}` : ""}`);
      if (Date.now() - running.since > STEADY_MS) running.failures = 0;
      running.retry = setTimeout(() => void this.#startCore(running), RETRY_MS[Math.min(running.failures++, RETRY_MS.length - 1)]);
      running.retry.unref();
    };
    child.on("error", (error) => end(error.message));
    // Not "exit": the last lines say why.
    child.on("close", (code, signal) => end(signal ?? `exit code ${code}`));
    child.stdin!.on("error", () => {});
    child.stdin!.end(computerConfig(running.network, running.webPort));
  }

  /** With a new key or node: a new process, once the old one is gone. */
  #restartCore(running: Running): void {
    running.failures = 0;
    running.error = null;
    if (running.starting) return;  // The one on its way reads the newest network.
    clearTimeout(running.retry);
    const old = running.child;
    if (!old) return void this.#startCore(running);
    running.child = null;
    running.starting = true;
    old.once("close", () => {
      if (this.#running === running) void this.#startCore(running);
    });
    endCore(old);
  }

  /**
   * After an update of Pi Web that needs another EasyTier. Nobody is asked: who
   * turned phone access on agreed to the download, and may be away with only the
   * phone. Until it is in, the version that is there carries on.
   */
  async #updateCore(running: Running, failures = 0): Promise<void> {
    if (this.#running !== running || !isOutdatedEasyTier(easyTierCore())) return;
    running.updating = true;
    await downloadEasyTier();
    running.updating = false;
    if (this.#running !== running) return;
    if (!isOutdatedEasyTier(easyTierCore())) {
      console.log(`[phone-access] EasyTier is now ${EASYTIER_VERSION}`);
      this.#restartCore(running);
      return;
    }
    console.warn(`[phone-access] EasyTier ${EASYTIER_VERSION} could not be downloaded: ${easyTierStatus().error}`);
    running.updateRetry = setTimeout(() => void this.#updateCore(running, failures + 1), UPDATE_RETRY_MS[Math.min(failures, UPDATE_RETRY_MS.length - 1)]);
    running.updateRetry.unref();
  }

  // MARK: What Settings shows

  async status(): Promise<PhoneAccessStatus> {
    const password = currentWebPassword();
    const easytier = easyTierStatus();
    const running = this.#running;
    const enabled = isPhoneAccessEnabled(this.#file);
    const nodes = nodesOf(running?.network ?? { nodes: null });
    const answer = (state: PhoneAccessState, more: Partial<PhoneAccessStatus> = {}): PhoneAccessStatus => ({
      enabled,
      state,
      port: null,
      failure: null,
      available: answersOnLoopback(),
      password: !password ? "none" : password.source,
      easytier,
      phones: [],
      nodes: running ? nodes.map((name) => ({ name, connected: false, ms: null })) : [],
      defaultNodes: DEFAULT_NODES,
      codeId: running ? codeId(this.#codeText(running)) : null,
      ...more,
    });
    if (!enabled) return answer("off");
    if (!running) {
      this.#keepLooking();
      const owner = this.#owner();
      if (owner) return answer("elsewhere", { port: owner.port });
      if (!password) return answer("no-password");
      if (!easytier.ready) return answer("no-easytier");
      return answer(this.#error ? "failed" : "starting", { failure: this.#error });
    }
    if (running.starting) return answer("starting");
    if (!running.child) return answer("failed", { failure: running.error });
    // It does not answer in its first moments.
    const found = await members(running.corePort, nodeAt(running.network)).catch(() => ({ phones: [], nodes: [] }));
    const shown = {
      // After a restart the nodes still tell of this computer's last easytier-core for a while.
      phones: found.phones.filter(({ address }) => address !== COMPUTER_ADDRESS)
        .map(({ address, host, ...way }) => ({ name: running.phoneNames.get(address) || (host === "phone" ? null : host), ...way })),
      nodes: nodes.map((name) => {
        const node = found.nodes.find((one) => one.name === name);
        return { name, connected: Boolean(node), ms: node?.ms ?? null };
      }),
    };
    if (shown.phones.length) return answer("connected", shown);
    if (found.nodes.length) return answer("waiting", shown);
    return answer(Date.now() - running.since > NODE_GRACE_MS ? "offline" : "starting", shown);
  }

  #codeText(running: Running): string {
    return phoneCode(running.network, { port: running.webPort, computer: this.#computer!, login: running.loginCode.current });
  }

  /** Null while it does not run here. */
  code(): PhoneAccessCode | null {
    const running = this.#running;
    if (!running) return null;
    const app = this.#codeText(running);
    const configText = phoneConfig(running.network, running.webPort);
    const install = qrCode(`${ANDROID_APP_URL}/download/pi-web-android.apk`);
    return { codeId: codeId(app), install, app: qrCode(app), appText: app, config: qrCode(configText), configText, address: `http://127.0.0.1:${running.webPort}` };
  }
}

/**
 * Windows tells only that a pid is some Node.js program, and `pi-web stop` leaves
 * the lock there, as it can only kill. But no other server has this one's port.
 */
const isOtherServer = (pid: number, port: number): boolean =>
  !(process.platform === "win32" && port === Number(process.env.PORT)) && isRecordProcess(pid, "next");

const codeId = (text: string): string => createHash("sha256").update(text).digest("base64url").slice(0, 16);

function endCore(child: ChildProcess): void {
  if (process.platform === "win32") child.kill();
  else (child.stdio[3] as Writable).destroy();
}

// instrumentation-node.ts and the routes each have their own copy of this module.
const INSTANCE: symbol = Symbol.for("pi-web:phone-access");

export function getPhoneAccess(): PhoneAccess {
  return ((globalThis as Record<symbol, unknown>)[INSTANCE] ??= new PhoneAccess()) as PhoneAccess;
}
