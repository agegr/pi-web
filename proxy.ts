import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthRetryAfterMs,
  recordAuthFailure,
  retryAfterSeconds,
} from "@/lib/auth-throttle";
import {
  isApiRequestAllowed,
  isApiRequestHostAllowed,
  isHtmlPreviewRequest,
} from "@/lib/request-security";
import { pageFramingHeaders } from "@/lib/frame-ancestors";
import {
  createWebSessionToken,
  isValidWebSessionToken,
  isValidBasicAuthorization,
  isWebPasswordEnabled,
  isWebSessionTokenDayOld,
  PI_WEB_SESSION_COOKIE,
  webSessionCookie,
} from "@/lib/web-auth";

function tooManyAttempts(retryAfterMs: number): NextResponse {
  return new NextResponse("Too many failed attempts", {
    status: 429,
    headers: {
      "Cache-Control": "no-store",
      "Retry-After": String(retryAfterSeconds(retryAfterMs)),
    },
  });
}

function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function proxy(request: NextRequest) {
  const response = routeRequest(request);
  // Every page answer, the redirects and refusals included, says who may
  // frame it; see lib/frame-ancestors.ts. API answers are not pages.
  if (!isApiPath(request.nextUrl.pathname)) {
    for (const [key, value] of pageFramingHeaders()) response.headers.set(key, value);
  }
  return response;
}

function routeRequest(request: NextRequest): NextResponse {
  // The HTML preview's page and files: its token, not the origin or the
  // cookie, authorizes them. The Host check still guards against rebinding.
  if (isHtmlPreviewRequest(request)) {
    return isApiRequestHostAllowed(request)
      ? NextResponse.next()
      : NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const isApiRequest = isApiPath(request.nextUrl.pathname);
  const isTrustedRequest = isApiRequest
    ? isApiRequestAllowed(request)
    : isApiRequestHostAllowed(request);

  if (!isTrustedRequest) {
    if (!isApiRequest) {
      return new NextResponse("Untrusted request", { status: 403 });
    }
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }

  const password = process.env.PI_WEB_PASSWORD;
  if (!isWebPasswordEnabled(password)) {
    if (request.nextUrl.pathname === "/login") {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  const sessionToken = request.cookies.get(PI_WEB_SESSION_COOKIE)?.value ?? "";
  let authenticated = isValidWebSessionToken(sessionToken, password);
  const authorization = isApiRequest ? request.headers.get("authorization") : null;
  if (!authenticated && authorization && /^Basic\s/i.test(authorization)) {
    // Every Basic header is a password guess, so it shares the login form's
    // throttle; otherwise any API path (or GET /api/web-auth) answers guesses
    // at full speed. While blocked even the right password is refused, or the
    // answer would leak. A success does not reset the counter: Basic clients
    // authenticate on every request, and each reset would hand an interleaved
    // guesser a fresh short block.
    const retryAfterMs = getAuthRetryAfterMs();
    if (retryAfterMs > 0) return tooManyAttempts(retryAfterMs);
    authenticated = isValidBasicAuthorization(authorization, password);
    if (!authenticated) recordAuthFailure();
  }
  if (request.nextUrl.pathname === "/login") {
    return authenticated
      ? NextResponse.redirect(new URL("/", request.url))
      : NextResponse.next();
  }
  if (request.nextUrl.pathname === "/api/web-auth") return NextResponse.next();

  if (!authenticated) {
    if (!isApiRequest) {
      const loginUrl = new URL("/login", request.url);
      if (request.nextUrl.search) {
        loginUrl.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
      }
      return NextResponse.redirect(loginUrl);
    }
    return new NextResponse("Authentication required", {
      status: 401,
      headers: {
        "Cache-Control": "no-store",
        "WWW-Authenticate": 'Basic realm="Pi Web", charset="UTF-8"',
      },
    });
  }

  const response = NextResponse.next();
  // Opening the page renews its sign-in once a day, so a browser in use is not
  // signed out every 30 days. An API answer never does: one that left before a
  // sign-out could arrive after it and sign the browser in again.
  if (!isApiRequest && isWebSessionTokenDayOld(sessionToken)) {
    response.cookies.set(webSessionCookie(request, createWebSessionToken(password)));
  }
  return response;
}

export const config = { matcher: ["/", "/login", "/api/:path*"] };
