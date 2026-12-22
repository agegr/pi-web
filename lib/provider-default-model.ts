import { getAgentDir, SettingsManager, type ModelRuntime } from "@earendil-works/pi-coding-agent";
import { writeDefaultPreferences } from "./default-preferences";
import { withDeferredProviderModels } from "./deferred-provider-models";

/**
 * pi's `defaultModelPerProvider` (`core/model-resolver.js`), the model its `/login` selects
 * for a provider. pi does not export it; `provider-default-model.test.mjs` fails once the
 * pinned pi's table differs from this copy, so a pi upgrade replaces it.
 */
export const PI_DEFAULT_MODEL_PER_PROVIDER: Readonly<Record<string, string>> = {
  "amazon-bedrock": "us.anthropic.claude-opus-5-5",
  "ant-ling": "Ling-3.1-flash",
  "anthropic": "claude-opus-5-5",
  "openai": "gpt-6.2-sol",
  "azure": "gpt-6.2-sol",
  "openai-codex": "gpt-6.2-sol",
  "radius": "deepseek-v4.1-flash",
  "nvidia": "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "deepseek": "deepseek-v4-pro",
  "google": "gemini-4-argon",
  "google-vertex": "gemini-4-argon",
  "google-ai-ultra": "gemini-helium",
  "github-copilot": "gpt-6.1-sol",
  "openrouter": "moonshotai/kimi-k2.7-code",
  "vercel-ai-gateway": "zai/glm-5.3",
  "xai": "grok-4.7",
  "groq": "openai/gpt-oss-120b",
  "cerebras": "gpt-oss-120b",
  "zai": "glm-5.3",
  "zai-coding-cn": "glm-5.3",
  "mistral": "mistral-medium-latest",
  "minimax": "MiniMax-M3",
  "minimax-cn": "MiniMax-M3",
  "moonshotai": "kimi-k2.7-code",
  "moonshotai-cn": "kimi-k2.7-code",
  "huggingface": "moonshotai/Kimi-K2.7-Code",
  "fireworks": "accounts/fireworks/models/kimi-k3",
  "together": "moonshotai/Kimi-K3",
  "baseten": "zai-org/GLM-5.3",
  "opencode": "kimi-k3.1-pro",
  "opencode-go": "kimi-k3.1-pro",
  "kimi-coding": "kimi-for-coding",
  "meta": "muse-spark-1.3",
  "cloudflare-workers-ai": "@cf/zai-org/glm-5.3",
  "cloudflare-ai-gateway": "workers-ai/@cf/zai-org/glm-5.3",
  "qwen-token-plan": "qwen3.8-max",
  "qwen-token-plan-cn": "qwen3.8-max",
  "qwen-token-plan-individual": "qwen3.8-max",
  "qwen-token-plan-individual-cn": "qwen3.8-max",
  "xiaomi": "mimo-v2.6-pro",
  "xiaomi-token-plan-cn": "mimo-v2.6-pro",
  "xiaomi-token-plan-ams": "mimo-v2.6-pro",
  "xiaomi-token-plan-sgp": "mimo-v2.6-pro",
};

type AvailableModel = { provider: string; id: string };

/**
 * Whether a session could start on any model, deferred extension providers included. A failed
 * read counts as yes: the sign-in then leaves the default model alone.
 */
export async function hasAvailableModel(runtime: ModelRuntime): Promise<boolean> {
  try {
    return (await withDeferredProviderModels(runtime).getAvailable()).length > 0;
  } catch {
    return true;
  }
}

/**
 * The model pi's `/login` selects for `provider` when there was no model before the sign-in
 * (`completeProviderAuthentication()`): the provider's entry in pi's table, once it is
 * available. Otherwise pi selects nothing and says to use `/model`.
 */
export function providerDefaultModel(
  provider: string,
  available: readonly AvailableModel[],
): { provider: string; modelId: string } | null {
  const defaultId = PI_DEFAULT_MODEL_PER_PROVIDER[provider];
  if (!defaultId) return null;
  return available.some((model) => model.provider === provider && model.id === defaultId)
    ? { provider, modelId: defaultId }
    : null;
}

/**
 * After a sign-in or a saved key that gave Pi Web its first model, save the provider's pi
 * default as the default model, as pi's `/login` does (`setModel(model, { persist: true })`),
 * so a new user starts chatting without picking one. `hadModel` is availability read before
 * the credential was stored. A failed write leaves the sign-in done; returns the saved model.
 *
 * A provider that recommends a model per account (Radius) gets nothing saved, as in pi: the
 * recommendation is not the user's preference, and a session without a saved default asks for
 * the current one when it starts (the SDK's `findInitialModel()`).
 */
export async function saveProviderDefaultAfterAuth(
  runtime: ModelRuntime,
  provider: string,
  hadModel: boolean,
): Promise<{ provider: string; modelId: string } | null> {
  if (hadModel) return null;
  try {
    if (runtime.getProvider(provider)?.getDefaultModelId) return null;
    const model = providerDefaultModel(provider, await runtime.getAvailable());
    if (!model) return null;
    const agentDir = getAgentDir();
    await writeDefaultPreferences(SettingsManager.create(agentDir, agentDir), { model });
    return model;
  } catch (error) {
    console.error(`[auth] Could not save ${provider}'s default model:`, error);
    return null;
  }
}
