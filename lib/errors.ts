export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A Node.js system error's `code`, such as `ENOENT`. */
export function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * The HTTP statuses a refusal answers with: 400 for a request that cannot be carried out as
 * asked (a bad argument, an unknown command), 404 for a session that does not exist, and 409
 * for one the session's state refuses now (it is running, being copied, its folder is gone).
 */
export type RefusalStatus = 400 | 404 | 409;

const REFUSAL_STATUSES: ReadonlySet<number> = new Set<RefusalStatus>([400, 404, 409]);

/**
 * A request refused, which is no fault of the server: the route answers with `status` instead
 * of 500. A plain Error with fields, read by `httpErrorStatus()`, never a class to test with
 * `instanceof`: the wrapper that throws it may come from another route's bundle (the events
 * route starts most wrappers), so class identity differs between routes. `refusal: true` marks
 * it as one: an error from the SDK or a provider may carry a `status` of its own (a provider's
 * 401 or 429), which is not this server's answer.
 */
export function refusal(message: string, status: RefusalStatus): Error & { status: RefusalStatus; refusal: true } {
  return Object.assign(new Error(message), { status, refusal: true as const });
}

/** The status a route answers a thrown error with: a refusal's own, else 500. */
export function httpErrorStatus(error: unknown): number {
  const fields = error as { status?: unknown; refusal?: unknown } | null | undefined;
  return fields?.refusal === true && typeof fields.status === "number" && REFUSAL_STATUSES.has(fields.status)
    ? fields.status
    : 500;
}
