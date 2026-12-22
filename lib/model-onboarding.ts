/**
 * The providers the empty new-session page offers when no model is available, in this order.
 * A short list of the common ones; Settings › Models › Add provider lists every one.
 */
export const ONBOARDING_PROVIDER_IDS = [
  "openrouter",
  "openai",
  "google",
  "opencode-go",
  "deepseek",
  "kimi-coding",
  "zai-coding-cn",
] as const;

export interface OnboardingProvider {
  id: string;
  name: string;
  /** Sign-in through Settings › Models' OAuth pane. */
  oauth: boolean;
  /** An API key through its API-key pane. */
  apiKey: boolean;
}

/** The part of `/api/auth/providers` the list reads. */
export interface AuthProvidersResponse {
  oauthProviders?: { id: string }[];
  apiKeyProviders?: { id: string }[];
  providerNames?: Record<string, string>;
}

/**
 * The listed providers this pi registers, with the ways each signs in, as the Models panel
 * lists them (`lib/provider-listing.ts`); a provider a pi upgrade dropped is left out.
 */
export function onboardingProviders(response: AuthProvidersResponse): OnboardingProvider[] {
  const oauth = new Set((response.oauthProviders ?? []).map((provider) => provider.id));
  const apiKey = new Set((response.apiKeyProviders ?? []).map((provider) => provider.id));
  return ONBOARDING_PROVIDER_IDS.flatMap((id) => {
    if (!oauth.has(id) && !apiKey.has(id)) return [];
    return [{ id, name: response.providerNames?.[id] || id, oauth: oauth.has(id), apiKey: apiKey.has(id) }];
  });
}

/**
 * Whether the new-session page offers the providers: once the model list has loaded and is
 * empty. A models.json error or a missing folder has its own banner, which names the cause.
 * Before the list answers, `expectsNone` decides: what the page last learned
 * (`lastSeenNoModels()`), so a user with no model does not see the composer flash first.
 */
export function showsModelOnboarding(state: {
  modelsListed: boolean;
  modelCount: number;
  modelError: string | null | undefined;
  missingCwd: string | null | undefined;
  expectsNone?: boolean;
}): boolean {
  // A failed load sets these without listing: its banner wins over the guess too.
  if (state.modelError || state.missingCwd) return false;
  if (!state.modelsListed) return Boolean(state.expectsNone);
  return state.modelCount === 0;
}

// The page's last answer to "is no model available?": the no-project page's
// check, then each new-session page's list. A new-session page opens on it
// while its own list loads, so picking a folder with no model goes straight
// to the providers. Page memory only: a wrong guess lasts one load.
let noModelsSeen = false;

export function recordModelAvailability(noModels: boolean): void {
  noModelsSeen = noModels;
}

export function lastSeenNoModels(): boolean {
  return noModelsSeen;
}

/**
 * Whether AppShell shows the no-project placeholder ("Get started"): wait until the
 * initial session list has settled and any auto-selected project has landed, so
 * returning users do not see the onboarding cards flash before their project opens.
 */
export function showsProjectPlaceholder(state: {
  initialSessionRestored: boolean;
  showChat: boolean;
  catalogLoaded: boolean;
  activeCwd: string | null;
  requestedCwd: string | null;
  hasRecentProjects: boolean;
}): boolean {
  if (!state.initialSessionRestored || state.showChat || !state.catalogLoaded) return false;
  if (!state.activeCwd && state.requestedCwd === null && state.hasRecentProjects) return false;
  return true;
}
