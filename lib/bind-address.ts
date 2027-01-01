/**
 * Where Pi Web listens, as bin/pi-web.js or bin/next-server.js tells it.
 * `next dev` says nothing and counts as loopback, its default here.
 */
function boundHostname(): string {
  return process.env.PI_WEB_HOSTNAME?.trim().toLowerCase().replace(/^\[|\]$/g, "") || "127.0.0.1";
}

/** Nothing but this computer reaches the port by itself. */
export function isLoopbackBind(hostname = boundHostname()): boolean {
  return hostname === "localhost" || hostname === "::1" || hostname.startsWith("127.");
}

/**
 * Whether 127.0.0.1 leads to Pi Web: where EasyTier and the gate hand a phone's
 * connection over. Not with "localhost", which Node on a Mac takes as ::1 alone.
 */
export function answersOnLoopback(hostname = boundHostname()): boolean {
  return ["127.0.0.1", "0.0.0.0", "::", "*"].includes(hostname);
}
