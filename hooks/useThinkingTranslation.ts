"use client";

import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { advanceThinkingPlan, openingThinkingSegment, renderThinkingTranslation, thinkingOpeningPreview } from "@/lib/thinking-translation";

const STORAGE_KEY = "pi-thinking-baidu-translation";
const API = "/api/thinking-translation";
const CACHE_ENTRIES = 128;
const BLOCK_CACHE_ENTRIES = 16;
const EMPTY_VALUES: (string | undefined)[] = [];
type Plan = ReturnType<typeof advanceThinkingPlan>;
type Progress = { plan: Plan; values: (string | undefined)[]; paused: boolean };
// null is a consumed live alias. A retiring live component must not republish it.
const blockProgress = new Map<string, Progress | null>();

function rememberProgress(key: string, progress: Progress | null) {
  if (blockProgress.get(key) === null) return;
  blockProgress.delete(key);
  blockProgress.set(key, progress);
  if (blockProgress.size > BLOCK_CACHE_ENTRIES) blockProgress.delete(blockProgress.keys().next().value!);
}

function loadProgress(key: string, liveAlias: string | null, source: string, finished: boolean): Progress | null {
  const own = blockProgress.get(key);
  const live = liveAlias === null ? undefined : blockProgress.get(liveAlias);
  if (liveAlias === null || !live) return own ?? null;
  // A capped prefix is not a snapshot. If the full live source cannot be
  // verified, neither claim that alias nor copy its translated offsets.
  if (source.length !== live.plan.length || source !== live.plan.prefix) {
    if (own) return own;
    const paused = { plan: advanceThinkingPlan(null, key, source, finished), values: EMPTY_VALUES, paused: true };
    rememberProgress(key, paused);
    return paused;
  }
  // Claim and publish synchronously in the commit phase. StrictMode or a second
  // mounted copy of this entry can see its own progress, but not reclaim it.
  rememberProgress(liveAlias, null);
  const migrated = own ?? { ...live, plan: { ...live.plan, identity: key } };
  rememberProgress(key, migrated);
  return migrated;
}
const translations = new Map<string, string>();
const listeners = new Set<() => void>();
let preference: boolean | undefined;

function readPreference() {
  try { return window.localStorage.getItem(STORAGE_KEY) === "true"; } catch { return false; }
}
function subscribe(listener: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      preference = undefined;
      listener();
    }
  };
  listeners.add(listener);
  window.addEventListener("storage", storage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", storage); };
}
function setPreference(enabled: boolean) {
  preference = enabled;
  try { window.localStorage.setItem(STORAGE_KEY, String(enabled)); } catch { /* in-memory for this page */ }
  for (const listener of listeners) listener();
}

type PageJob = { start: () => void; cancel: () => void };
const pageQueue: PageJob[] = [];
const pageActive = new Set<PageJob>();
const pageListeners = new Set<() => void>();
function pumpPage() {
  while (pageActive.size < 10 && pageQueue.length) {
    const job = pageQueue.shift()!;
    pageActive.add(job);
    job.start();
  }
}
function notifyPage() {
  queueMicrotask(() => { for (const listener of pageListeners) listener(); });
}
function backgroundRequest<T>(method: "GET" | "POST", run: (body: T, ok: boolean) => void, fail: () => void, text?: string): (() => void) | null {
  if (method === "POST" && pageActive.size + pageQueue.length >= 42) return null;
  const controller = new AbortController();
  let disposed = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let start: ReturnType<typeof setTimeout> | undefined;
  const job: PageJob = {
    start: () => {
      start = setTimeout(() => {
        start = undefined;
        deadline = setTimeout(() => { controller.abort(); if (!disposed) fail(); }, method === "POST" ? 60_000 : 20_000);
        const options: RequestInit & { priority: "low" } = {
          method, cache: "no-store", redirect: "error", priority: "low", signal: controller.signal,
          ...(text === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }),
        };
        void fetch(API, options).then(async response => {
          const body = await response.json() as T;
          if (!disposed && !controller.signal.aborted) run(body, response.ok);
        }).catch(() => { if (!disposed && !controller.signal.aborted) fail(); }).finally(() => {
          clearTimeout(deadline);
          if (method === "POST") { pageActive.delete(job); pumpPage(); notifyPage(); }
        });
      }, 0);
    },
    cancel: () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(deadline);
      controller.abort();
      const index = pageQueue.indexOf(job);
      if (index !== -1) pageQueue.splice(index, 1);
      // Before fetch starts there is no unsettled promise holding the slot.
      if (start !== undefined) {
        clearTimeout(start);
        // start is cleared below once the actual fetch has begun.
        pageActive.delete(job);
      }
      pumpPage();
      notifyPage();
    },
  };
  if (method === "POST") { pageQueue.push(job); pumpPage(); }
  else job.start();
  return job.cancel;
}

type Status = "loading" | "not-configured" | "error";
// Bounded near-viewport margin for collapsed openings.
export const THINKING_PREVIEW_ROOT_MARGIN = "200px 0px";

/** Collapsed blocks request only while this element is near the viewport. */
export function useThinkingTranslation(expanded: boolean, identity: string, original: string | null, finished: boolean, rememberBlock: boolean, liveAlias: string | null) {
  const optedIn = useSyncExternalStore(subscribe, () => preference ?? readPreference(), () => false);
  const [wasExpanded, setWasExpanded] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const [preview, setPreview] = useState(false);
  // Opt-in covers this block and future expansions, not other blocks already open.
  if (expanded !== wasExpanded) {
    setWasExpanded(expanded);
    setAllowed(expanded && optedIn);
  } else if (allowed && !optedIn) {
    setAllowed(false);
  }
  // An explicit opt-in covers this block while expanded; a collapsed block needs opt-in plus near-viewport.
  const enabled = expanded ? optedIn && allowed : optedIn && preview;
  // A collapsed block only ever asks for its opening; an expanded one for everything.
  const scope = enabled && original !== null;
  const active = scope;
  const [restoredIdentity, setRestoredIdentity] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const retryOnRestore = useRef<string | null>(null);
  const [gate, setGate] = useState<null | true | "not-configured" | "error">(null);
  const ready = active && restoredIdentity === identity;
  if (ready) {
    const current = advanceThinkingPlan(progress?.plan ?? null, identity, original, finished);
    if (current !== progress?.plan) {
      setProgress(progress?.plan.epoch === current.epoch
        ? { ...progress, plan: current }
        : { plan: current, values: EMPTY_VALUES, paused: false });
    }
  }
  if (!active && gate !== null) setGate(null);
  const plan = ready ? progress?.plan : undefined;
  const values = ready ? progress?.values ?? EMPTY_VALUES : EMPTY_VALUES;
  const opening = !expanded && original !== null ? openingThinkingSegment(original, finished) : null;
  const previewValues = opening && plan ? 1 : 0;
  const limit = expanded ? plan?.segments.length ?? 0 : Math.min(previewValues, plan?.segments.length ?? 0);
  const done = !plan || Array.from({ length: limit }, (_, index) => values[index]).every(value => value !== undefined);
  const paused = ready && !!progress?.paused;
  const current = useRef({ identity, plan, progress, ready, gate, paused, limit });
  current.current = { identity, plan, progress, ready, gate, paused, limit };
  const pending = useRef(new Map<number, () => void>());
  const [, capacityChanged] = useState(0);
  useLayoutEffect(() => {
    const listener = () => capacityChanged(value => value + 1);
    pageListeners.add(listener);
    return () => { pageListeners.delete(listener); };
  }, []);

  useLayoutEffect(() => {
    if (!active || restoredIdentity === identity) return;
    const saved = rememberBlock ? loadProgress(identity, liveAlias, original, finished) : null;
    setProgress(saved && retryOnRestore.current === identity ? { ...saved, paused: false } : saved);
    retryOnRestore.current = null;
    setRestoredIdentity(identity);
  }, [active, restoredIdentity, identity, rememberBlock, liveAlias, original, finished]);

  useLayoutEffect(() => {
    if (ready && rememberBlock && progress) rememberProgress(identity, progress);
  }, [ready, rememberBlock, identity, progress]);

  useLayoutEffect(() => {
    if (!ready || gate !== null) return;
    return backgroundRequest<{ enabled?: unknown }>("GET", (body, ok) => {
      setGate(ok && body?.enabled === true ? true : ok && body?.enabled === false ? "not-configured" : "error");
    }, () => setGate("error")) ?? undefined;
  }, [ready, gate]);

  // Only lifecycle changes invalidate requests; appends and successful siblings do not.
  useLayoutEffect(() => {
    const owned = pending.current;
    return () => { for (const cancel of owned.values()) cancel(); owned.clear(); };
  }, [ready, identity, plan?.epoch, gate, paused]);

  useLayoutEffect(() => {
    for (const [index, cancel] of pending.current) {
      if (index >= limit) { cancel(); pending.current.delete(index); }
    }
    if (!ready || gate !== true || paused || !plan) return;
    const epoch = plan.epoch;
    const publish = (next: Progress) => {
      current.current.progress = next;
      if (rememberBlock) rememberProgress(identity, next);
      setProgress(next);
    };
    const valid = (index: number, text: string) => {
      const latest = current.current;
      return latest.ready && latest.gate === true && !latest.paused && latest.identity === identity
        && latest.plan?.epoch === epoch && latest.plan.segments[index]?.text === text && index < latest.limit;
    };
    const accept = (index: number, text: string, translation: string) => {
      if (!valid(index, text)) return;
      const latest = current.current.progress!;
      const next = latest.values.slice();
      next[index] = translation;
      publish({ ...latest, values: next });
    };
    const pause = () => {
      const latest = current.current;
      if (latest.identity !== identity || latest.plan?.epoch !== epoch || !latest.progress) return;
      latest.paused = true;
      publish({ ...latest.progress, paused: true });
      for (const cancel of pending.current.values()) cancel();
      pending.current.clear();
    };
    for (let index = 0; index < limit; index++) {
      const segment = plan.segments[index];
      if (values[index] !== undefined || pending.current.has(index)) continue;
      const cached = translations.get(segment.text);
      if (cached !== undefined) {
        const timer = setTimeout(() => { pending.current.delete(index); accept(index, segment.text, cached); }, 0);
        pending.current.set(index, () => clearTimeout(timer));
        continue;
      }
      const cancel = backgroundRequest<{ translation?: unknown; error?: unknown }>("POST", (body, ok) => {
        if (!valid(index, segment.text)) return;
        pending.current.delete(index);
        if (!ok || typeof body?.translation !== "string" || !body.translation.trim() || body.translation.length > 8_000) {
          pause();
          if (body?.error === "not-configured") setGate("not-configured");
          return;
        }
        translations.set(segment.text, body.translation);
        if (translations.size > CACHE_ENTRIES) translations.delete(translations.keys().next().value!);
        accept(index, segment.text, body.translation);
      }, () => { if (valid(index, segment.text)) { pending.current.delete(index); pause(); } }, segment.text);
      if (!cancel) break; // Page capacity becoming free wakes this effect; no polling or busy retry.
      pending.current.set(index, cancel);
    }
  });

  const status: Status | null = !active ? null : typeof gate === "string" ? gate
    : paused ? "error" : !done ? "loading" : null;
  const text = active && gate === true && plan ? renderThinkingTranslation(original, plan.segments, expanded ? values : values.slice(0, previewValues)) : original;
  const collapsedText = active && gate === true && plan && original !== null ? thinkingOpeningPreview(original, plan.segments, values) : null;
  return {
    enabled, status, showPreview: optedIn,
    /** Whether a collapsed header is near enough to schedule its opening. */
    setPreview,
    collapsedText,
    setEnabled(next: boolean) {
      if (next && restoredIdentity === identity) {
        setProgress(previous => previous?.paused ? { ...previous, paused: false } : previous);
      } else if (next) retryOnRestore.current = identity;
      setAllowed(next);
      setPreference(next);
    },
    text,
  };
}
