import type { Api, CacheRetention, Model } from "@earendil-works/pi-ai";

/**
 * Prompt caching for a request nothing will follow up on (a session title, a model test): none,
 * so no provider bills a cache write nobody reads.
 *
 * Except on a model that asks for session headers (`compat.sendSessionAffinityHeaders`): pi leaves
 * those out as well when caching is off, and some gateways refuse a request without them (#2358).
 */
export function oneShotCacheRetention(model: Model<Api>): CacheRetention {
  const compat = model.compat as { sendSessionAffinityHeaders?: boolean } | undefined;
  return compat?.sendSessionAffinityHeaders ? "short" : "none";
}
