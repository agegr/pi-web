import type { McpConfigFieldRef } from "./api-types";
import { THINKING_TRANSLATION_VARIABLES, WEB_PASSWORD_VARIABLE } from "./host-credentials";
import { isRecord } from "./is-record";

// Which values of an `mcp.json` entry pi resolves before it connects, and the
// credential rules over them. Client-safe: the
// add pane (`components/mcp-add-helpers.ts`) previews and pre-blocks with the
// same walk the server-side reader, the transport and the routes use
// (re-exported by `lib/mcp-transport.ts`), so a change to which fields pi
// resolves is made once.

export { WEB_PASSWORD_VARIABLE };

export interface McpResolvedConfigValue extends McpConfigFieldRef {
  value: string;
}

/** The SDK's value parsers `findWebPasswordField()` needs; the browser passes its port of them. */
export interface McpConfigValueParsers {
  isCommandConfigValue(value: string): boolean;
  getConfigValueEnvVarNames(value: string): string[];
}

function stringEntries(value: unknown): [string, string][] {
  return isRecord(value)
    ? Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string")
    : [];
}

/**
 * The values pi resolves in this process before it connects: `${NAME}`,
 * `$NAME`, `!command`. The SDK's transport resolves a stdio entry's `env`, and
 * an HTTP entry's headers and `oauth.clientSecret`, telling them apart by
 * whether `url` is present. Anything else is used as written. Accepts an
 * entry the SDK has not validated: values that are not strings are skipped.
 */
export function resolvedConfigValues(config: unknown): McpResolvedConfigValue[] {
  if (!isRecord(config)) return [];
  if (!("url" in config)) {
    return stringEntries(config.env).map(([name, value]) => ({ kind: "env", name, value }));
  }
  const values: McpResolvedConfigValue[] = stringEntries(config.headers).map(([name, value]) => ({
    kind: "header",
    name,
    value,
  }));
  const clientSecret = isRecord(config.oauth) ? config.oauth.clientSecret : undefined;
  if (typeof clientSecret === "string") values.push({ kind: "oauth-client-secret", value: clientSecret });
  return values;
}

/**
 * Values resolve against this process's environment, which still holds the
 * credentials, so removing them from the server's environment is not enough. Names
 * compare case-insensitively, as Windows resolves them. A `!command` can read
 * the variable without a `$` reference, so any mention counts; the SDK still
 * runs it with this process's whole environment.
 */
function findCredentialReference<Name extends string>(
  config: unknown,
  parsers: McpConfigValueParsers,
  variables: readonly Name[],
): { field: McpConfigFieldRef; variable: Name } | undefined {
  for (const { value, ...field } of resolvedConfigValues(config)) {
    let variable: Name | undefined;
    if (parsers.isCommandConfigValue(value)) {
      const command = value.toUpperCase();
      variable = variables.find((name) => command.includes(name));
    } else {
      const references = parsers.getConfigValueEnvVarNames(value).map((name) => name.toUpperCase());
      variable = variables.find((name) => references.includes(name));
    }
    if (variable) return { field, variable };
  }
  return undefined;
}

export function findWebPasswordField(config: unknown, parsers: McpConfigValueParsers): McpConfigFieldRef | undefined {
  return findCredentialReference(config, parsers, [WEB_PASSWORD_VARIABLE])?.field;
}

export function findThinkingTranslationCredentialReference(config: unknown, parsers: McpConfigValueParsers) {
  return findCredentialReference(config, parsers, THINKING_TRANSLATION_VARIABLES);
}
