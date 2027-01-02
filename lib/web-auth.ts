import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PI_WEB_AUTH_USERNAME = "pi";
/** The session cookie of an https page. */
export const PI_WEB_SESSION_COOKIE = "pi_web_session";
/**
 * That of a plain-http page. A host's ports and schemes share one cookie jar,
 * and a browser refuses to let an http answer replace a Secure cookie: under
 * one name, a sign-in at https://host:30143 left http://host:30141 answering
 * the right password with 200 and its page with the login page again.
 */
export const PI_WEB_HTTP_SESSION_COOKIE = "pi_web_session_http";
export const PI_WEB_SESSION_MAX_AGE = 60 * 60 * 24 * 30;

function hashSecret(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function secretsEqual(actual: string, expected: string): boolean {
  return timingSafeEqual(hashSecret(actual), hashSecret(expected));
}

export function isWebPasswordEnabled(
  password: string | undefined,
): password is string {
  return typeof password === "string" && password.length > 0;
}

export function isValidWebPassword(
  suppliedPassword: string,
  password: string | undefined,
): boolean {
  return isWebPasswordEnabled(password) && secretsEqual(suppliedPassword, password);
}

export function isValidBasicAuthorization(
  authorization: string | null,
  password: string | undefined,
): boolean {
  if (!isWebPasswordEnabled(password) || !authorization) return false;

  const match = /^Basic\s+(\S+)$/i.exec(authorization);
  if (!match) return false;

  let credentials: string;
  try {
    const decoded = Buffer.from(match[1], "base64");
    if (decoded.toString("base64") !== match[1]) return false;
    credentials = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
  } catch {
    return false;
  }

  const separator = credentials.indexOf(":");
  if (separator === -1) return false;

  const username = credentials.slice(0, separator);
  const suppliedPassword = credentials.slice(separator + 1);
  const usernameMatches = secretsEqual(username, PI_WEB_AUTH_USERNAME);
  const passwordMatches = isValidWebPassword(suppliedPassword, password);
  return usernameMatches && passwordMatches;
}

function sessionSignature(payload: string, password: string): string {
  return createHmac("sha256", password).update(`pi-web-session:${payload}`, "utf8").digest("hex");
}

export function createWebSessionToken(
  password: string,
  now = Date.now(),
  nonce = randomBytes(16).toString("hex"),
): string {
  const payload = `v1.${Math.floor(now / 1000) + PI_WEB_SESSION_MAX_AGE}.${nonce}`;
  return `${payload}.${sessionSignature(payload, password)}`;
}

export function isValidWebSessionToken(
  token: string | undefined,
  password: string | undefined,
  now = Date.now(),
): boolean {
  if (!token || !isWebPasswordEnabled(password)) return false;

  const match = /^(v1\.(\d+)\.[a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
  if (!match) return false;

  const expiresAt = Number(match[2]);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(now / 1000)) return false;
  return secretsEqual(match[3], sessionSignature(match[1], password));
}

/**
 * Whether either session cookie signs this request in. Both count whatever the
 * scheme: an https page is sent both, one possibly from another Pi Web on the
 * host, and http sign-ins from before the names differed are under the other.
 */
export function hasValidWebSession(
  cookies: { get(name: string): { value: string } | undefined },
  password: string | undefined,
): boolean {
  return [PI_WEB_SESSION_COOKIE, PI_WEB_HTTP_SESSION_COOKIE]
    .some((name) => isValidWebSessionToken(cookies.get(name)?.value, password));
}

/** The cookie a sign-in answers with. */
export function webSessionCookie(password: string, secure: boolean) {
  return {
    name: secure ? PI_WEB_SESSION_COOKIE : PI_WEB_HTTP_SESSION_COOKIE,
    value: createWebSessionToken(password),
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: PI_WEB_SESSION_MAX_AGE,
  };
}

export function isSecureRequest(request: Request): boolean {
  return new URL(request.url).protocol === "https:"
    || request.headers.get("x-forwarded-proto")?.split(",", 1)[0]?.trim() === "https";
}
