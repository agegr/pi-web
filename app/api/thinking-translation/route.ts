import { baiduThinkingConfig, readThinkingJson, translateThinking } from "@/lib/baidu-thinking-translation";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import { isThinkingProse, THINKING_TRANSLATION_SEGMENT_LIMIT } from "@/lib/thinking-translation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function GET(request: Request) {
  if (!isApiRequestAllowed(request)) return reply({ error: "request-denied" }, 403);
  return reply({ enabled: baiduThinkingConfig() !== null });
}

export async function POST(request: Request) {
  if (!isApiRequestAllowed(request)) return reply({ error: "request-denied" }, 403);
  if (!hasJsonContentType(request)) return reply({ error: "invalid-content-type" }, 415);
  const config = baiduThinkingConfig();
  if (!config) return reply({ error: "not-configured" }, 503);
  let body: unknown;
  try {
    body = await readThinkingJson(request.body, 24 * 1024, AbortSignal.any([request.signal, AbortSignal.timeout(3_000)]));
  } catch (error) {
    return error instanceof RangeError ? reply({ error: "too-large" }, 413) : reply({ error: "invalid-body" }, 400);
  }
  if (body === null || typeof body !== "object" || Object.getPrototypeOf(body) !== Object.prototype || Object.keys(body).length !== 1
    || !Object.hasOwn(body, "text")) return reply({ error: "invalid-body" }, 400);
  const { text } = body as { text: unknown };
  if (typeof text !== "string" || [...text].length > THINKING_TRANSLATION_SEGMENT_LIMIT || !isThinkingProse(text)) {
    return reply({ error: "invalid-text" }, 400);
  }
  const result = await translateThinking(text, config, request.signal);
  return reply(result, "translation" in result ? 200 : result.error === "unavailable" ? 502 : 429);
}
