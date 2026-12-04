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

/**
 * A request refused, which is no fault of the server: the route answers with `status` instead
 * of 500. A plain Error with a field, read by `httpErrorStatus()`, never a class to test with
 * `instanceof`: the wrapper that throws it may come from another route's bundle (the events
 * route starts most wrappers), so class identity differs between routes.
 */
export function refusal(message: string, status: RefusalStatus): Error & { status: RefusalStatus } {
  return Object.assign(new Error(message), { status });
}

/** The status a route answers a thrown error with: a refusal's own, else 500. */
export function httpErrorStatus(error: unknown): number {
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 500 ? status : 500;
}
