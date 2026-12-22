import { addSubscription, removeSubscription, type PushSubscriptionRecord } from "@/lib/web-push";
import { getLocalePlugin } from "@/lib/i18n/registry";

export const dynamic = "force-dynamic";

interface SubscribeRequestBody {
  subscription?: Partial<PushSubscriptionRecord>;
  locale?: string;
  /** The browser's notification switches; anything but `false` (an older page sends none) is on. */
  turnComplete?: unknown;
  needsInput?: unknown;
}

function isValidEndpoint(endpoint: unknown): endpoint is string {
  return typeof endpoint === "string" && /^https:\/\//.test(endpoint);
}

function isValidSubscription(subscription: Partial<PushSubscriptionRecord> | undefined): subscription is PushSubscriptionRecord {
  if (typeof subscription !== "object" || subscription === null) return false;
  if (!isValidEndpoint(subscription.endpoint)) return false;
  const keys = subscription.keys;
  if (typeof keys !== "object" || keys === null) return false;
  return typeof keys.p256dh === "string" && keys.p256dh.length > 0
    && typeof keys.auth === "string" && keys.auth.length > 0;
}

async function readBody<T>(req: Request): Promise<T | null> {
  try {
    const body: unknown = await req.json();
    return typeof body === "object" && body !== null ? body as T : null;
  } catch {
    return null;
  }
}

// POST /api/push/subscribe - register a browser push subscription and the kinds
// of notification it wants. Upserts by endpoint, so the client can safely
// re-send its subscription on every load and whenever a switch changes.
export async function POST(req: Request): Promise<Response> {
  const body = await readBody<SubscribeRequestBody>(req);
  if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

  if (!isValidSubscription(body.subscription)) {
    return Response.json({ error: "Invalid push subscription" }, { status: 400 });
  }

  const locale = typeof body.locale === "string" ? getLocalePlugin(body.locale)?.id ?? "en" : "en";
  await addSubscription({
    endpoint: body.subscription.endpoint,
    keys: body.subscription.keys,
    locale,
    turnComplete: body.turnComplete !== false,
    needsInput: body.needsInput !== false,
  });
  return Response.json({ ok: true });
}

// DELETE /api/push/subscribe - the browser turned notifications off: forget its
// subscription. An endpoint not on record answers ok too.
export async function DELETE(req: Request): Promise<Response> {
  const body = await readBody<{ endpoint?: unknown }>(req);
  if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  if (!isValidEndpoint(body.endpoint)) {
    return Response.json({ error: "Invalid push subscription" }, { status: 400 });
  }
  await removeSubscription(body.endpoint);
  return Response.json({ ok: true });
}
