import type { McpServerConfig, McpTransportFactory } from "@earendil-works/pi-coding-agent";
import type { McpConfigFieldRef } from "./api-types";
import { findThinkingTranslationCredentialReference, findWebPasswordField, resolvedConfigValues, WEB_PASSWORD_VARIABLE, type McpResolvedConfigValue } from "./mcp-config-values";
import type { PiSdkInternals } from "./pi-sdk-internals";
import { sanitizeProjectCommandEnvironment } from "./project-command-env";

// The resolved-value walk and the PI_WEB_PASSWORD rule are client-safe (`lib/mcp-config-values.ts`).
export { findWebPasswordField, resolvedConfigValues, WEB_PASSWORD_VARIABLE, type McpResolvedConfigValue };

// MCP servers are started on behalf of a project like its bash commands, so
// they get the same environment: the server's own, without the variables that
// configure or guard this Next.js process (ADR 0006, "Safety → Environment").
// The SDK's default stdio transport passes the whole `process.env` instead.


type TransportInternals = Pick<
  PiSdkInternals,
  "createDefaultTransport" | "StdioTransport" | "getConfigValueEnvVarNames" | "isCommandConfigValue"
>;
type ConfigValueInternals = Pick<PiSdkInternals, "getConfigValueEnvVarNames" | "isCommandConfigValue">;

export interface PiWebMcpTransportOptions {
  /** Environment stdio servers start from, before sanitizing. Defaults to `process.env` at connect time. */
  baseEnvironment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** `env "KEY"`, `header "Name"` or `oauth.clientSecret`, for messages. */
export function describeConfigField(field: McpConfigFieldRef): string {
  if (field.kind === "oauth-client-secret") return "oauth.clientSecret";
  return `${field.kind} "${field.name}"`;
}

/** `findWebPasswordField()` as the field's description, for messages. */
export function findWebPasswordReference(
  config: McpServerConfig,
  internals: ConfigValueInternals,
): string | undefined {
  const field = findWebPasswordField(config, internals);
  return field && describeConfigField(field);
}

function credentialError(name: string, field: string, variable: string): string {
  return `MCP server "${name}" ${field} references ${variable}, which Pi Web does not pass to MCP servers`;
}

export function findThinkingTranslationCredentialError(name: string, config: McpServerConfig, internals: ConfigValueInternals): string | undefined {
  const reference = findThinkingTranslationCredentialReference(config, internals);
  return reference && credentialError(name, describeConfigField(reference.field), reference.variable);
}

/** The SDK's `/mcp login` can resolve a client secret without opening a transport. */
export function findMcpRegistrationCredentialError(name: string, config: McpServerConfig, internals: ConfigValueInternals): string | undefined {
  const translationError = findThinkingTranslationCredentialError(name, config, internals);
  // Leave password-only env/header entries to the existing transport guard.
  const bypassesTransport = "url" in config && config.oauth?.clientSecret !== undefined
    && findWebPasswordField({ url: config.url, oauth: config.oauth }, internals);
  if (!translationError && !bypassesTransport) return undefined;
  const passwordField = findWebPasswordReference(config, internals);
  return passwordField ? credentialError(name, passwordField, WEB_PASSWORD_VARIABLE) : translationError;
}

/** The sanitized environment with the server's own `env` on top; a Windows name replaces any casing of itself. */
function serverEnvironment(
  baseEnvironment: NodeJS.ProcessEnv,
  configured: Record<string, string>,
  platform: NodeJS.Platform,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(sanitizeProjectCommandEnvironment(baseEnvironment, platform))) {
    if (value !== undefined) environment[name] = value;
  }
  for (const [name, value] of Object.entries(configured)) {
    if (platform === "win32") {
      for (const existing of Object.keys(environment)) {
        if (existing.toUpperCase() === name.toUpperCase()) delete environment[existing];
      }
    }
    environment[name] = value;
  }
  return environment;
}

/**
 * The transport factory pi-web gives the SDK's MCP connections. HTTP servers
 * use the SDK's transport unchanged. A stdio server gets the transport the
 * SDK would build, with every option it passes (command and args with `~`
 * expanded, cwd resolved against the session, piped stderr) and its `env`
 * values resolved by the SDK, but started with `inheritEnv: false` from the
 * sanitized environment. It never falls back to the SDK's stdio transport.
 */
export function createPiWebMcpTransportFactory(
  internals: TransportInternals,
  options: PiWebMcpTransportOptions = {},
): McpTransportFactory {
  const platform = options.platform ?? process.platform;
  return (entry, cwd, authProvider) => {
    const field = findWebPasswordReference(entry.config, internals);
    if (field) {
      throw new Error(credentialError(entry.name, field, WEB_PASSWORD_VARIABLE));
    }
    const translationError = findThinkingTranslationCredentialError(entry.name, entry.config, internals);
    if (translationError) throw new Error(translationError);
    const transport = internals.createDefaultTransport(entry, cwd, authProvider);
    if ("url" in entry.config) return transport;
    if (!(transport instanceof internals.StdioTransport)) {
      throw new Error(`MCP server "${entry.name}": the SDK did not create a stdio transport`);
    }
    const { env: configured = {}, ...stdioOptions } = transport.options;
    // `env` must hold only the entry's own values; anything else would be the
    // SDK passing environment that pi-web has not sanitized.
    const declared = new Set(Object.keys(entry.config.env ?? {}));
    const unexpected = Object.keys(configured).find((name) => !declared.has(name));
    if (unexpected !== undefined) {
      throw new Error(`MCP server "${entry.name}": the SDK set environment variable ${unexpected}, which its config does not declare`);
    }
    return new internals.StdioTransport({
      ...stdioOptions,
      env: serverEnvironment(options.baseEnvironment ?? process.env, configured, platform),
      inheritEnv: false,
    });
  };
}
