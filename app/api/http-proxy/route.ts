import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { NextResponse } from "next/server";
import type { HttpProxySettingsResponse } from "@/lib/api-types";
import { writePrivateFileAtomicSync } from "@/lib/atomic-file";
import { getGlobalSettingsPath, readGlobalSettings, updateGlobalSettings } from "@/lib/global-settings-file";
import { parseHttpProxy, resolveHttpProxies, setHttpProxy } from "@/lib/http-dispatcher";
import { readRegularFileText } from "@/lib/regular-file";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";

export const dynamic = "force-dynamic";

// pi has no "off" for `httpProxy` but its absence, so the URL a switch-off takes out of
// settings.json waits here, credentials included, for the next switch-on (#2473).
function switchedOffPath(settingsPath: string): string {
  return join(dirname(settingsPath), "pi-web-http-proxy.json");
}

function readSwitchedOffProxy(settingsPath: string): string | undefined {
  try {
    const text = readRegularFileText(switchedOffPath(settingsPath), 64 * 1024);
    return text ? parseHttpProxy(JSON.parse(text)?.httpProxy) : undefined;
  } catch {
    // Only a convenience: without it the address is typed again.
    return undefined;
  }
}

function proxyResponse(proxyUrl: string | undefined, settingsPath: string) {
  const address = proxyUrl ?? readSwitchedOffProxy(settingsPath);
  const url = address ? new URL(address) : undefined;
  return NextResponse.json({
    enabled: !!proxyUrl,
    // Display only: the saved URL may include proxy credentials.
    displayAddress: url ? `${url.protocol}//${url.host}` : null,
    sources: resolveHttpProxies(proxyUrl).sources,
  } satisfies HttpProxySettingsResponse, { headers: { "Cache-Control": "no-store" } });
}

function errorResponse(error: unknown) {
  const message = error instanceof SyntaxError ? "Invalid JSON in global settings.json"
    : error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET() {
  try {
    const settingsPath = getGlobalSettingsPath();
    return await readGlobalSettings(settingsPath, (settings) => (
      proxyResponse(parseHttpProxy(settings.httpProxy), settingsPath)
    ));
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PUT(req: Request) {
  if (!isApiRequestAllowed(req)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(req)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: { enabled?: unknown; httpProxy?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body?.enabled !== "boolean") {
    return NextResponse.json({ error: "enabled must be a boolean" }, { status: 400 });
  }
  const settingsPath = getGlobalSettingsPath();
  let proxyUrl: string | undefined;
  if (body.enabled && body.httpProxy == null) {
    // Switched on without an address: the one it was switched off with, or, from a page
    // that has not seen it switched on elsewhere, the one in use.
    try {
      proxyUrl = await readGlobalSettings(settingsPath, (settings) => (
        parseHttpProxy(settings.httpProxy) ?? readSwitchedOffProxy(settingsPath)
      ));
    } catch (error) {
      return errorResponse(error);
    }
  } else if (body.enabled) {
    proxyUrl = parseHttpProxy(body.httpProxy);
  }
  if (body.enabled && !proxyUrl) {
    const missing = body.httpProxy == null || (typeof body.httpProxy === "string" && !body.httpProxy.trim());
    return NextResponse.json(missing
      ? { reason: "proxy-required", error: "A proxy URL is required" }
      : { reason: "invalid-proxy", error: "Invalid proxy URL" }, { status: 400 });
  }
  try {
    if (proxyUrl || existsSync(settingsPath)) {
      await updateGlobalSettings(settingsPath, (settings) => {
        if (proxyUrl) {
          settings.httpProxy = proxyUrl;
          return;
        }
        const switchedOff = parseHttpProxy(settings.httpProxy);
        if (switchedOff) {
          writePrivateFileAtomicSync(switchedOffPath(settingsPath), `${JSON.stringify({ httpProxy: switchedOff }, null, 2)}\n`);
        }
        delete settings.httpProxy;
      });
    }
    // Apply the latest saved value under the read lock, including a concurrent save.
    return await readGlobalSettings(settingsPath, (settings) => {
      const savedProxy = parseHttpProxy(settings.httpProxy);
      setHttpProxy(savedProxy);
      // Back in settings.json: no second copy of its credentials stays behind.
      if (savedProxy) rmSync(switchedOffPath(settingsPath), { force: true });
      return proxyResponse(savedProxy, settingsPath);
    });
  } catch (error) {
    return errorResponse(error);
  }
}
