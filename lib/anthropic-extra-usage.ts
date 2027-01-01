import type { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { StartupIssue } from "./startup-issues";

/** pi's TUI wording; its last sentence names the setting, since Pi Web has no `/settings`. */
const WARNING = "Anthropic subscription auth is active. Third-party harness usage draws from extra usage and is billed per token, not your Claude plan limits. Manage extra usage at https://claude.ai/settings/usage. Set `warnings.anthropicExtraUsage` to false in pi's settings.json to hide this warning.";

const WARNED_KEY = Symbol.for("pi-web:anthropic-extra-usage-warned");

/**
 * What pi's TUI warns of (`maybeWarnAboutAnthropicSubscriptionAuth()`): a session on an Anthropic
 * model signed in with a Claude subscription, whose requests are billed per token as extra usage.
 * Once per server process, as the TUI's is once per pi process; undefined otherwise.
 *
 * Only the credential's kind is read, never the key: the TUI resolves it to recognize a
 * subscription token stored as an API key, which would run a `!command` key on every start here.
 */
export async function anthropicExtraUsageIssue(options: {
  provider: string | undefined;
  modelRuntime: Pick<ModelRuntime, "checkAuth">;
  settingsManager: Pick<SettingsManager, "getWarnings">;
}): Promise<StartupIssue | undefined> {
  const store = globalThis as Record<symbol, boolean | undefined>;
  if (options.provider !== "anthropic" || store[WARNED_KEY]) return undefined;
  if (options.settingsManager.getWarnings().anthropicExtraUsage === false) return undefined;
  const auth = await options.modelRuntime.checkAuth("anthropic").catch(() => undefined);
  if (auth?.type !== "oauth" && auth?.source !== "ANTHROPIC_OAUTH_TOKEN") return undefined;
  // Another session may have warned while this one waited.
  if (store[WARNED_KEY]) return undefined;
  store[WARNED_KEY] = true;
  return { type: "warning", message: WARNING };
}
