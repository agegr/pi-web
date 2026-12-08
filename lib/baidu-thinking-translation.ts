import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { isWebPasswordEnabled } from "./web-auth";

const BAIDU_URL = "https://fanyi-api.baidu.com/api/trans/vip/translate";
const MAX_WAIT_MS = 5_000;
const START_SPACING_MS = 100;
const MAX_ACTIVE = 10;
const JOB_MS = 50_000;
const RETRY_DELAYS = [500, 1_000, 2_000];
const MAX_QUEUED = 4;
const MAX_WAITERS = 32;
const CACHE_ENTRIES = 128;
const WINDOWS = [{ ms: 60_000, chars: 6_000, requests: 30 }, { ms: 3_600_000, chars: 60_000, requests: 300 }];

type Config = { appId: string; secret: string };
type Result = { translation: string } | { error: "busy" | "budget" | "unavailable" };
type AttemptResult = Result & { retryable?: boolean };
const unavailable: Result = { error: "unavailable" };

export function baiduThinkingConfig(env = process.env): Config | null {
  const appId = env.PI_WEB_BAIDU_APP_ID;
  const secret = env.PI_WEB_BAIDU_SECRET;
  return isWebPasswordEnabled(env.PI_WEB_PASSWORD ?? "") && appId?.trim() && secret?.trim() ? { appId, secret } : null;
}

export function baiduThinkingSign(appId: string, text: string, salt: string, secret: string): string {
  return createHash("md5").update(appId + text + salt + secret).digest("hex");
}

export async function readThinkingJson(body: ReadableStream<Uint8Array> | null, maxBytes: number, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  if (!body) throw new SyntaxError();
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const decode = (bytes?: Uint8Array, stream = false) => {
    try { return decoder.decode(bytes, { stream }); } catch { throw new SyntaxError("Invalid UTF-8"); }
  };
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new RangeError();
      text += decode(value, true);
    }
    return JSON.parse(text + decode());
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

async function attemptBaiduThinking(
  text: string, { appId, secret }: Config, fetcher: typeof fetch, timeoutMs: number, external?: AbortSignal,
): Promise<AttemptResult> {
  const salt = randomBytes(16).toString("hex");
  const signal = external ? AbortSignal.any([external, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetcher(BAIDU_URL, {
      method: "POST", redirect: "error", cache: "no-store", signal,
      body: new URLSearchParams({ q: text, from: "en", to: "zh", appid: appId, salt, sign: baiduThinkingSign(appId, text, salt, secret) }),
    });
  } catch {
    return { ...unavailable, retryable: !external?.aborted };
  }
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    return { ...unavailable, retryable: !response.redirected && (response.status === 429 || response.status >= 500) };
  }
  try {
    const data = await readThinkingJson(response.body, 64 * 1024, signal) as {
      error_code?: unknown; trans_result?: { src?: unknown; dst?: unknown }[];
    } | null;
    if (!data || typeof data !== "object") return unavailable;
    if ("error_code" in data) return { ...unavailable, retryable: ["52001", "52002", "54003", "54005"].includes(String(data.error_code)) };
    if (!Array.isArray(data.trans_result) || data.trans_result.length !== 1) return unavailable;
    const result = data.trans_result[0];
    if (result?.src !== text || typeof result.dst !== "string" || !result.dst.trim()
      || /[\r\n\x00-\x1f\x7f]|\p{Surrogate}/u.test(result.dst)
      || result.dst.length > Math.min(8_000, Math.max(128, text.length * 6))) return unavailable;
    return { translation: result.dst.trim() };
  } catch (error) {
    // Bad JSON, UTF-8 and over-limit bodies are terminal; stream/network failures may recover.
    return { ...unavailable, retryable: !external?.aborted && (signal.aborted || !(error instanceof SyntaxError || error instanceof RangeError)) };
  }
}

export async function requestBaiduThinking(text: string, config: Config, fetcher = fetch, timeoutMs = 10_000): Promise<Result> {
  const result = await attemptBaiduThinking(text, config, fetcher, timeoutMs);
  return "translation" in result ? { translation: result.translation } : { error: result.error };
}

// All attempts, including retries, share admission, spacing and rolling budgets.
export function createBaiduThinkingQueue(
  dispatch: (text: string, config: Config, signal: AbortSignal) => Promise<AttemptResult> =
    (text, config, signal) => attemptBaiduThinking(text, config, fetch, 10_000, signal),
  now = () => performance.now(),
) {
  type Waiter = (result: Result) => void;
  type Job = { text: string; config: Config; waiters: Set<Waiter>; closed: boolean; attempts: number;
    deadline: number; due: number; queuedUntil: number; controller?: AbortController;
    expiry?: ReturnType<typeof setTimeout>; queueExpiry?: ReturnType<typeof setTimeout> };
  const jobs = new Map<string, Job>();
  const queue: Job[] = [];
  const active = new Set<Job>();
  const cache = new Map<string, { translation: string }>();
  const charges: { at: number; chars: number }[] = [];
  let wake: ReturnType<typeof setTimeout> | undefined;
  let lastStart = -Infinity;
  let waiterCount = 0;

  function dequeue(job: Job) {
    const index = queue.indexOf(job);
    if (index !== -1) queue.splice(index, 1);
    clearTimeout(job.queueExpiry);
  }
  function finish(job: Job, result: Result) {
    if (job.closed) return;
    job.closed = true;
    dequeue(job);
    clearTimeout(job.expiry);
    if (jobs.get(job.text) === job) jobs.delete(job.text);
    job.controller?.abort();
    for (const waiter of [...job.waiters]) waiter(result);
  }
  function enqueue(job: Job, due: number): boolean {
    if (active.size + queue.length >= MAX_ACTIVE + MAX_QUEUED) return false;
    job.due = due;
    job.queuedUntil = now() + MAX_WAIT_MS;
    job.queueExpiry = setTimeout(() => { finish(job, { error: "busy" }); pump(); }, MAX_WAIT_MS);
    queue.push(job);
    return true;
  }
  function pump() {
    clearTimeout(wake);
    wake = undefined;
    if (active.size >= MAX_ACTIVE || !queue.length) return;
    const at = now();
    for (const job of [...queue]) {
      if (at >= job.deadline) finish(job, unavailable);
      else if (at >= job.queuedUntil) finish(job, { error: "busy" });
    }
    if (!queue.length) return;
    const eligible = queue.find(job => job.due <= at);
    const next = Math.max(lastStart + START_SPACING_MS, eligible ? at : Math.min(...queue.map(job => job.due)));
    if (!eligible || next > at) { wake = setTimeout(pump, Math.max(1, next - at)); return; }
    const job = eligible;
    dequeue(job);
    const chars = [...job.text].length;
    while (charges.length && charges[0].at <= at - WINDOWS[1].ms) charges.shift();
    if (WINDOWS.some(window => {
      const recent = charges.filter(charge => charge.at > at - window.ms);
      return recent.length >= window.requests || chars + recent.reduce((sum, charge) => sum + charge.chars, 0) > window.chars;
    })) { finish(job, { error: "budget" }); pump(); return; }
    charges.push({ at, chars });
    lastStart = at;
    job.attempts++;
    job.controller = new AbortController();
    active.add(job);
    let attempt: Promise<AttemptResult>;
    try { attempt = dispatch(job.text, job.config, job.controller.signal); }
    catch { attempt = Promise.resolve({ ...unavailable, retryable: true }); }
    void attempt.catch((): AttemptResult => ({ ...unavailable, retryable: true })).then(result => {
        active.delete(job);
        job.controller = undefined;
        if (!job.closed) {
          if (now() >= job.deadline) finish(job, unavailable);
          else if ("translation" in result) {
            const value = { translation: result.translation };
            cache.set(job.text, value);
            if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
            finish(job, value);
          } else if (result.error === "unavailable" && result.retryable && job.attempts <= RETRY_DELAYS.length) {
            if (!enqueue(job, now() + RETRY_DELAYS[job.attempts - 1])) finish(job, { error: "busy" });
          } else finish(job, { error: result.error });
        }
        pump();
      });
    pump();
  }
  return (text: string, config: Config, signal: AbortSignal): Promise<Result> => {
    if (signal.aborted) return Promise.resolve(unavailable);
    const cached = cache.get(text);
    if (cached) { cache.delete(text); cache.set(text, cached); return Promise.resolve(cached); }
    if (waiterCount >= MAX_WAITERS) return Promise.resolve({ error: "busy" });
    let job = jobs.get(text);
    if (!job) {
      if (active.size + queue.length >= MAX_ACTIVE + MAX_QUEUED) return Promise.resolve({ error: "busy" });
      job = { text, config, waiters: new Set(), closed: false, attempts: 0, deadline: now() + JOB_MS, due: 0, queuedUntil: 0 };
      jobs.set(text, job);
      const created = job;
      created.expiry = setTimeout(() => { finish(created, unavailable); pump(); }, JOB_MS);
      enqueue(created, now());
    }
    const pending = job;
    return new Promise(resolve => {
      let settled = false;
      const complete: Waiter = result => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abort);
        pending.waiters.delete(complete);
        waiterCount--;
        if (!pending.waiters.size) finish(pending, unavailable);
        resolve(result);
      };
      const abort = () => { complete(unavailable); pump(); };
      waiterCount++;
      pending.waiters.add(complete);
      signal.addEventListener("abort", abort, { once: true });
      pump();
    });
  };
}

const queueKey = Symbol.for("pi-web:baidu-thinking-translation");
const server = globalThis as typeof globalThis & { [queueKey]?: ReturnType<typeof createBaiduThinkingQueue> };
export const translateThinking = server[queueKey] ??= createBaiduThinkingQueue();
