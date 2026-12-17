"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { onboardingProviders, recordModelAvailability, showsModelOnboarding, type AuthProvidersResponse, type OnboardingProvider } from "@/lib/model-onboarding";
import type { ModelsSettingsTarget } from "@/lib/settings-navigation";
import { ProviderIcon } from "./ProviderIcon";

interface Props {
  /** Opens Settings › Models on the provider's pane, or on Add provider for the rest. */
  onOpenModelsSettings: (target: ModelsSettingsTarget) => void;
  /** The id of the step title that names the list (GetStarted). */
  labelledBy: string;
}

/**
 * The "Get started" page's model step (GetStarted) while no model is available: each opens its own
 * sign-in or API-key pane in Settings › Models, where every sign-in already runs. Once one
 * signs in, the server saves pi's default model for it (`lib/provider-default-model.ts`).
 */
export function ModelOnboarding({ onOpenModelsSettings, labelledBy }: Props) {
  const { t } = useI18n();
  // null until the list answers, so the rows appear at once rather than one by one.
  const [providers, setProviders] = useState<OnboardingProvider[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/providers", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() as Promise<AuthProvidersResponse> : {}))
      .then((data) => setProviders(onboardingProviders(data)))
      // A failed list still leaves Add provider, which loads its own.
      .catch(() => { if (!controller.signal.aborted) setProviders([]); });
    return () => controller.abort();
  }, []);

  if (!providers) return null;
  return (
    <div className="model-onboarding">
      <ul className="model-onboarding-grid" aria-labelledby={labelledBy}>
        {providers.map((provider) => (
          <li key={provider.id} className="model-onboarding-provider">
            <span className="model-onboarding-head">
              <span className="model-onboarding-icon"><ProviderIcon id={provider.id} size={22} /></span>
              <span className="model-onboarding-name">{provider.name}</span>
            </span>
            <span className="model-onboarding-actions">
              {provider.oauth && (
                <button
                  type="button"
                  className="model-onboarding-action"
                  aria-label={`${provider.name}: ${t("i18n.login")}`}
                  onClick={() => onOpenModelsSettings({ type: "oauth", providerId: provider.id })}
                >
                  {t("i18n.login")}
                </button>
              )}
              {provider.apiKey && (
                <button
                  type="button"
                  className="model-onboarding-action"
                  aria-label={`${provider.name}: API key`}
                  onClick={() => onOpenModelsSettings({ type: "apikey", providerId: provider.id })}
                >
                  API key
                </button>
              )}
            </span>
          </li>
        ))}
        <li className="model-onboarding-more-cell">
          <button
            type="button"
            className="model-onboarding-more"
            onClick={() => onOpenModelsSettings({ type: "add-provider" })}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" />
            </svg>
            {t("chat.modelOnboardingAll")}
          </button>
        </li>
      </ul>
    </div>
  );
}

/**
 * Whether no model is available, for the page shown before a project is picked. That page has
 * no folder for `/api/models` (a new user's allow-list is empty until one is picked), so it asks
 * the agent dir's runtime, as Settings › Models does. False until it answers or when it fails,
 * so its model step never flashes. `refreshKey` reloads it, as closing Settings does.
 */
export function useNoModelsAvailable(enabled: boolean, refreshKey: number): boolean {
  const [noModels, setNoModels] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch("/api/models/enabled", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() as Promise<{ availableTotal?: number; modelError?: string }> : null))
      .then((data) => {
        if (typeof data?.availableTotal !== "number") {
          setNoModels(false);
          return;
        }
        const none = showsModelOnboarding({
          modelsListed: true,
          modelCount: data.availableTotal,
          modelError: data.modelError,
          missingCwd: null,
        });
        // The new-session page a pick opens starts from it (`lastSeenNoModels()`).
        recordModelAvailability(none);
        setNoModels(none);
      })
      .catch(() => { if (!controller.signal.aborted) setNoModels(false); });
    return () => controller.abort();
  }, [enabled, refreshKey]);
  return enabled && noModels;
}
