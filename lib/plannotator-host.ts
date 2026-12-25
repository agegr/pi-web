// Plannotator plan mode bridge (lib/plannotator-host.ts).
//
// The installed `@plannotator/pi-extension` runs inside the session's own process. It exposes
// two documented contracts on pi's event bus that a host can read:
//   - `plannotator:request` with action `plan-mode` (mode: status | enter | exit | toggle)
//     answers `{ status: "handled", result: { phase } }`;
//   - `plannotator:session-opened` / `plannotator:session-closed` (action `plan-review`, URL,
//     id) announce each plan review.
// Its plan review UI is a local HTTP server bound to loopback; this host talks to that server
// from the pi-web server, so the page works from any device and never needs the plugin's port.
// Nothing here changes extension behavior or adds fields to pi's extension API.

import { randomUUID } from "node:crypto";
import type {
  PiWebAgentEvent,
  PlanModePhase,
  PlanReviewClosedBy,
  PlanReviewOutcome,
  PlanReviewSummary,
} from "./agent-events";
import { refusal } from "./errors";

export const PLANNOTATOR_REQUEST_CHANNEL = "plannotator:request";
export const PLANNOTATOR_SESSION_OPENED_CHANNEL = "plannotator:session-opened";
export const PLANNOTATOR_SESSION_CLOSED_CHANNEL = "plannotator:session-closed";
/** The extension command that registers the plugin's plan mode. */
export const PLANNOTATOR_PLAN_MODE_COMMAND = "plannotator-plan-mode";

const PLAN_MODE_REQUEST_TIMEOUT_MS = 2000;
const REVIEW_FETCH_TIMEOUT_MS = 5000;
/** How soon an unanswered plan-mode request is asked again (a plugin not ready yet). */
const PLAN_MODE_RETRY_MS = 3000;

/** The part of pi's EventBus this host uses (`createEventBus()` in pi). */
export interface PlannotatorEventBus {
  on(channel: string, handler: (data: unknown) => void): () => void;
  emit(channel: string, data: unknown): void;
}

export type PlannotatorPlanPhase = PlanModePhase;
export type PlannotatorPlanModeRequest = "status" | "enter" | "exit" | "toggle";
export type PlannotatorReviewOutcome = PlanReviewOutcome;
export type PlannotatorClosedBy = PlanReviewClosedBy;

export interface PlannotatorPlanModeState {
  available: boolean;
  phase: PlannotatorPlanPhase;
}

export type PlannotatorPlanModeResult = PlannotatorPlanModeState & {
  status: "handled" | "unavailable" | "timeout" | "error";
  error?: string;
};

export type PlannotatorOpenReview = PlanReviewSummary;

export interface PlanVersionInfo {
  version: number;
  totalVersions?: number;
}

export type PlannotatorPlanReviewView = PlanReviewSummary & {
  plan: string;
  planRevision: number | null;
  planPath?: string;
  versionInfo?: PlanVersionInfo;
  previousPlan?: string | null;
};

export type PlannotatorDecision = "approve" | "deny";

export interface PlannotatorDecisionInput {
  /** Notes sent with an approval, or the reason a plan is denied. */
  feedback?: unknown;
  /** The plan revision the page showed; the plugin refuses a stale one with 409 plan_revised. */
  planRevision?: unknown;
}

export interface NormalizedPlanDecision {
  decision: PlannotatorDecision;
  feedback?: string;
  planRevision?: number;
}

export interface PlannotatorDecisionResult {
  savedPath?: string;
}

/** An error from the plugin's review server with the plugin's own status/code to pass on. */
export interface PlannotatorDecisionError extends Error {
  refusal: true;
  status: 400 | 409;
  code?: string;
  planRevision?: number;
}

type ParsedOpened = PlannotatorOpenReview & { action: "plan-review" };

type ParsedClosed = ParsedOpened & { outcome: PlannotatorReviewOutcome; closedBy?: PlannotatorClosedBy };

type PlanModeReply =
  | { status: "handled"; phase: PlannotatorPlanPhase }
  | { status: "unavailable" | "error" | "timeout"; error?: string };

interface LoadedPlan {
  plan: string;
  planRevision: number | null;
  planPath?: string;
  versionInfo?: PlanVersionInfo;
  previousPlan?: string | null;
  /** Kept on the server only: the plugin's stale-tab nonce. */
  serverSession?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlanPhase(value: unknown): value is PlanModePhase {
  return value === "idle" || value === "planning" || value === "executing";
}

function isModeRequest(value: unknown): value is PlannotatorPlanModeRequest {
  return value === "status" || value === "enter" || value === "exit" || value === "toggle";
}

function isReviewUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && Boolean(url.port);
  } catch {
    return false;
  }
}

/**
 * The loopback base URL of a review server advertised by the plugin. The advertised host may
 * be a tailnet/LAN name (remote mode) or a loopback subdomain; the server itself accepts the
 * request on loopback with the port preserved, and the Host allowlist admits loopback names.
 * Only an explicit http(s) URL with a numeric port is accepted.
 */
export function plannotatorLoopbackBase(advertisedUrl: string): string | null {
  try {
    const url = new URL(advertisedUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const port = Number(url.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return `${url.protocol}//127.0.0.1:${port}`;
  } catch {
    return null;
  }
}

export function parsePlanReviewOpened(data: unknown): ParsedOpened | null {
  if (!isRecord(data)) return null;
  const { id, action, url, openedAt } = data;
  if (typeof id !== "string" || id.length === 0 || id.length > 256) return null;
  if (action !== "plan-review") return null;
  if (!isReviewUrl(url)) return null;
  const opened = typeof openedAt === "number" && Number.isFinite(openedAt) ? openedAt : Date.now();
  return { id, action: "plan-review", url, openedAt: opened };
}

function reviewOutcome(value: unknown): PlannotatorReviewOutcome {
  return value === "approved" || value === "submitted" || value === "closed" ? value : "closed";
}

function reviewClosedBy(value: unknown): PlannotatorClosedBy | undefined {
  return value === "reviewer" || value === "agent" || value === "stopped" || value === "error" ? value : undefined;
}

export function parsePlanReviewClosed(data: unknown): ParsedClosed | null {
  const opened = parsePlanReviewOpened(data);
  if (!opened) return null;
  const record = data as Record<string, unknown>;
  const closedBy = reviewClosedBy(record.closedBy);
  return { ...opened, outcome: reviewOutcome(record.outcome), ...(closedBy ? { closedBy } : {}) };
}

/**
 * Validate and normalize a plan-review decision body. The route and `decide()` share this
 * single validation: already-normalized values pass it again unchanged.
 */
export function normalizePlanDecision(
  decision: unknown,
  input: PlannotatorDecisionInput = {},
): NormalizedPlanDecision {
  if (decision !== "approve" && decision !== "deny") {
    throw refusal("decision must be approve or deny", 400);
  }
  if (input.feedback !== undefined && typeof input.feedback !== "string") {
    throw refusal("feedback must be a string", 400);
  }
  const feedback = typeof input.feedback === "string" ? input.feedback.trim() : "";
  if (decision === "deny" && !feedback) {
    throw refusal("Feedback is required to deny a plan", 400);
  }
  const planRevision = input.planRevision;
  if (planRevision !== undefined && (
    typeof planRevision !== "number" || !Number.isInteger(planRevision) || planRevision < 0
  )) {
    throw refusal("planRevision must be a non-negative integer", 400);
  }
  return {
    decision,
    ...(feedback ? { feedback } : {}),
    ...(typeof planRevision === "number" ? { planRevision } : {}),
  };
}

/**
 * Ask the extension's plan-mode action over its event bus and wait for its reply. The extension
 * answers asynchronously; `respond` may be called later, or never when no instance listens.
 */
export function requestPlanMode(
  bus: PlannotatorEventBus,
  mode: PlannotatorPlanModeRequest,
  timeoutMs = PLAN_MODE_REQUEST_TIMEOUT_MS,
): Promise<PlanModeReply> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (reply: PlanModeReply) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(reply);
    };
    timer = setTimeout(() => finish({ status: "timeout" }), Math.max(1, timeoutMs));
    timer.unref?.();
    try {
      bus.emit(PLANNOTATOR_REQUEST_CHANNEL, {
        requestId: randomUUID(),
        action: "plan-mode",
        payload: { mode },
        respond: (response: unknown) => {
          if (!isRecord(response)) {
            finish({ status: "error", error: "Invalid plan-mode response" });
            return;
          }
          if (response.status === "handled") {
            const result = response.result;
            const phase = isRecord(result) ? result.phase : undefined;
            if (isPlanPhase(phase)) finish({ status: "handled", phase });
            else finish({ status: "error", error: "Invalid plan-mode phase" });
            return;
          }
          const error = typeof response.error === "string" && response.error ? response.error : undefined;
          if (response.status === "unavailable") finish({ status: "unavailable", ...(error ? { error } : {}) });
          else finish({ status: "error", ...(error ? { error } : {}) });
        },
      });
    } catch (error) {
      finish({ status: "error", error: error instanceof Error ? error.message : String(error) });
    }
  });
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await response.json();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function decisionError(status: number, data: Record<string, unknown> | null): Error {
  const code = typeof data?.code === "string" && data.code ? data.code : undefined;
  const message = typeof data?.error === "string" && data.error.trim()
    ? data.error.trim()
    : `Plannotator plan review refused the decision (HTTP ${status})`;
  if (status === 409 || status === 404) {
    const error = refusal(message, 409) as unknown as PlannotatorDecisionError;
    if (code) error.code = code;
    if (code === "plan_revised" && typeof data?.planRevision === "number") error.planRevision = data.planRevision;
    return error;
  }
  if (status === 400) {
    const error = refusal(message, 400) as unknown as PlannotatorDecisionError;
    if (code) error.code = code;
    return error;
  }
  return new Error(message);
}

export interface PlannotatorHostOptions {
  bus: PlannotatorEventBus;
  /** Emits a pi-web event to the session's stream(s). */
  emit: (event: PiWebAgentEvent) => void;
  /** Whether the running session has the plugin's plan-mode command registered. */
  hasExtension: () => boolean;
  /** Test seam. */
  fetch?: typeof fetch;
}

export class PlannotatorHost {
  private readonly bus: PlannotatorEventBus;
  private readonly emitPage: (event: PiWebAgentEvent) => void;
  private readonly hasExtension: () => boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly unsubscribers: Array<() => void> = [];

  private available = false;
  private phase: PlannotatorPlanPhase = "idle";
  /** Whether the plugin has answered at least once: makes an unavailable state authoritative. */
  private probed = false;
  private openReview: PlannotatorOpenReview | null = null;
  private loaded: LoadedPlan | null = null;
  private refreshInFlight: Promise<void> | null = null;
  private refreshQueued = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: PlannotatorHostOptions) {
    this.bus = options.bus;
    this.emitPage = options.emit;
    this.hasExtension = options.hasExtension;
    this.fetchImpl = options.fetch ?? fetch;
    try {
      this.unsubscribers.push(this.bus.on(PLANNOTATOR_SESSION_OPENED_CHANNEL, (data) => this.handleSessionEvent(data, false)));
      this.unsubscribers.push(this.bus.on(PLANNOTATOR_SESSION_CLOSED_CHANNEL, (data) => this.handleSessionEvent(data, true)));
    } catch (error) {
      console.error("[pi-web] failed to subscribe to Plannotator events:", error instanceof Error ? error.message : error);
    }
  }

  /**
   * Events to replay to a stream that just subscribed. Once the plugin has answered, the
   * plan-mode state is always included (an unavailable session must not leave the page's
   * settings guess showing). Before the first answer only a known active phase is replayed.
   */
  snapshotEvents(): PiWebAgentEvent[] {
    const events: PiWebAgentEvent[] = [];
    if (this.probed || this.available || this.phase !== "idle") {
      events.push({ type: "plannotator_plan_mode", available: this.available, phase: this.phase });
    }
    if (this.openReview) {
      events.push({ type: "plannotator_plan_review_opened", review: { ...this.openReview } });
    }
    return events;
  }

  /** Refresh the phase from the extension, coalescing overlapping calls. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return this.refreshInFlight;
    }
    const run = this.runRefresh().finally(() => {
      this.refreshInFlight = null;
      if (this.refreshQueued && !this.disposed) {
        this.refreshQueued = false;
        void this.refresh();
      }
    });
    this.refreshInFlight = run;
    return run;
  }

  /** Enter, leave or toggle plan mode (or read its phase) over the extension's event bus. */
  async setPlanMode(mode: PlannotatorPlanModeRequest): Promise<PlannotatorPlanModeResult> {
    if (!isModeRequest(mode)) {
      throw refusal("mode must be status, enter, exit or toggle", 400);
    }
    if (this.disposed) {
      return { status: "unavailable", available: this.available, phase: this.phase, error: "Session is closing" };
    }
    if (!this.extensionPresent()) {
      this.clearRetry();
      this.updatePlanMode(false, "idle");
      return { status: "unavailable", available: this.available, phase: this.phase };
    }
    const reply = await requestPlanMode(this.bus, mode, PLAN_MODE_REQUEST_TIMEOUT_MS);
    if (this.disposed) {
      return { status: "unavailable", available: this.available, phase: this.phase, error: "Session is closing" };
    }
    if (reply.status === "handled") {
      this.clearRetry();
      this.updatePlanMode(true, reply.phase);
      return { status: "handled", available: this.available, phase: this.phase };
    }
    // The command is registered, but the action did not answer (a plugin instance not
    // ready yet, a stale session): keep the phase we knew, mark it unavailable and ask
    // again shortly.
    this.updatePlanMode(false, this.phase);
    this.scheduleRetry();
    return {
      status: reply.status,
      available: this.available,
      phase: this.phase,
      ...(reply.error ? { error: reply.error } : {}),
    };
  }

  /** Read the current plan of the open plan review (if any) from the plugin's local server. */
  async loadReview(): Promise<PlannotatorPlanReviewView | null> {
    const review = this.openReview;
    if (!review) return null;
    const loaded = await this.fetchPlan(review);
    // A review that closed or was replaced while the response was on its way is not ours.
    if (this.disposed || this.openReview?.id !== review.id) return null;
    this.loaded = loaded;
    return viewOf(review, loaded);
  }

  /** Approve or deny the open plan review through the plugin's local server. */
  async decide(
    decision: unknown,
    input: PlannotatorDecisionInput = {},
  ): Promise<PlannotatorDecisionResult> {
    const normalized = normalizePlanDecision(decision, input);
    const review = this.openReview;
    if (!review || this.disposed) throw refusal("No plan review is open", 409);
    const base = plannotatorLoopbackBase(review.url);
    if (!base) throw refusal("Plan review is no longer reachable", 409);

    let loaded = this.loaded;
    if (!loaded) {
      loaded = await this.fetchPlan(review);
      this.loaded = loaded;
    }
    const body: Record<string, unknown> = {};
    if (loaded.serverSession) body.serverSession = loaded.serverSession;
    if (normalized.planRevision !== undefined) body.planRevision = normalized.planRevision;
    if (normalized.feedback) body.feedback = normalized.feedback;

    let response: Response;
    try {
      response = await this.fetchImpl(`${base}/api/${normalized.decision === "approve" ? "approve" : "deny"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REVIEW_FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(
        `Could not reach the Plannotator plan review: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const data = await readJsonRecord(response);
    if (!response.ok) {
      if (response.status === 409) {
        // The plugin moved on: the next poll must read the live plan/nonce again.
        this.loaded = null;
      }
      throw decisionError(response.status, data);
    }
    return typeof data?.savedPath === "string" ? { savedPath: data.savedPath } : {};
  }

  /** Stop listening and drop state as the wrapper closes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearRetry();
    for (const unsubscribe of this.unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // The bus may already be cleared.
      }
    }
    this.openReview = null;
    this.loaded = null;
  }

  private extensionPresent(): boolean {
    try {
      return this.hasExtension();
    } catch {
      return false;
    }
  }

  private clearRetry(): void {
    if (!this.retryTimer) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.refresh();
    }, PLAN_MODE_RETRY_MS);
    this.retryTimer.unref?.();
  }

  private updatePlanMode(available: boolean, phase: PlannotatorPlanPhase): void {
    const changed = !this.probed || this.available !== available || this.phase !== phase;
    this.probed = true;
    this.available = available;
    this.phase = phase;
    if (!this.disposed && changed) {
      this.emitPage({ type: "plannotator_plan_mode", available, phase });
    }
  }

  private async runRefresh(): Promise<void> {
    if (this.disposed) return;
    if (!this.extensionPresent()) {
      this.clearRetry();
      this.updatePlanMode(false, "idle");
      return;
    }
    const reply = await requestPlanMode(this.bus, "status", PLAN_MODE_REQUEST_TIMEOUT_MS);
    if (this.disposed) return;
    if (reply.status === "handled") {
      this.clearRetry();
      this.updatePlanMode(true, reply.phase);
    } else {
      this.updatePlanMode(false, this.phase);
      this.scheduleRetry();
    }
  }

  private handleSessionEvent(data: unknown, closed: boolean): void {
    if (this.disposed) return;
    if (closed) {
      const event = parsePlanReviewClosed(data);
      if (!event || !this.openReview || this.openReview.id !== event.id) return;
      this.openReview = null;
      this.loaded = null;
      this.emitPage({
        type: "plannotator_plan_review_closed",
        id: event.id,
        outcome: event.outcome,
        ...(event.closedBy ? { closedBy: event.closedBy } : {}),
      });
      void this.refresh();
      return;
    }
    const event = parsePlanReviewOpened(data);
    if (!event) return;
    const same = this.openReview?.id === event.id && this.openReview.url === event.url;
    this.openReview = { id: event.id, url: event.url, openedAt: event.openedAt };
    this.loaded = null;
    if (!same) {
      this.emitPage({ type: "plannotator_plan_review_opened", review: { ...this.openReview } });
    }
    void this.refresh();
  }

  private async fetchPlan(review: PlannotatorOpenReview): Promise<LoadedPlan> {
    const base = plannotatorLoopbackBase(review.url);
    if (!base) throw new Error("The plan review URL is not a reachable HTTP address");
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}/api/plan`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(REVIEW_FETCH_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(
        `Could not reach the Plannotator plan review: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const data = await readJsonRecord(response);
    if (!response.ok) {
      const message = typeof data?.error === "string" && data.error ? data.error : `HTTP ${response.status}`;
      if (response.status === 404 || response.status === 409) throw refusal(message, 409);
      throw new Error(`Plannotator plan review answered: ${message}`);
    }
    if (!data || typeof data.plan !== "string") {
      throw new Error("Plannotator plan review returned no plan");
    }
    const rawVersionInfo = isRecord(data.versionInfo) ? data.versionInfo : null;
    const versionInfo: PlanVersionInfo | undefined = rawVersionInfo && typeof rawVersionInfo.version === "number"
      && Number.isFinite(rawVersionInfo.version)
      ? {
          version: rawVersionInfo.version,
          ...(typeof rawVersionInfo.totalVersions === "number" && Number.isFinite(rawVersionInfo.totalVersions)
            ? { totalVersions: rawVersionInfo.totalVersions }
            : {}),
        }
      : undefined;
    const previousPlan = typeof data.previousPlan === "string" || data.previousPlan === null
      ? data.previousPlan
      : undefined;
    const planPath = typeof data.planPath === "string" && data.planPath ? data.planPath : undefined;
    const serverSession = typeof data.serverSession === "string" && data.serverSession ? data.serverSession : undefined;
    const planRevision = typeof data.planRevision === "number" && Number.isFinite(data.planRevision)
      ? data.planRevision
      : null;
    return {
      plan: data.plan,
      planRevision,
      ...(planPath ? { planPath } : {}),
      ...(versionInfo ? { versionInfo } : {}),
      ...(previousPlan !== undefined ? { previousPlan } : {}),
      ...(serverSession ? { serverSession } : {}),
    };
  }
}

function viewOf(review: PlannotatorOpenReview, loaded: LoadedPlan): PlannotatorPlanReviewView {
  return {
    id: review.id,
    url: review.url,
    openedAt: review.openedAt,
    plan: loaded.plan,
    planRevision: loaded.planRevision,
    ...(loaded.planPath ? { planPath: loaded.planPath } : {}),
    ...(loaded.versionInfo ? { versionInfo: loaded.versionInfo } : {}),
    ...(loaded.previousPlan !== undefined ? { previousPlan: loaded.previousPlan } : {}),
  };
}
