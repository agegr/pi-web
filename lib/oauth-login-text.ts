import type { MessageKey, Translate } from "@/lib/i18n/types";

/**
 * The English text pi's built-in sign-ins show (prompts, choices, notices,
 * progress, link labels) and the message each reads as in Pi Web. pi has no
 * translations of its own: text matched here is shown in the user's locale,
 * anything else (an extension provider's, or a line pi reworded) as pi sent it.
 * `{name}` stands for a part pi fills in; it matches any text and is passed to
 * the message under the same name. `lib/oauth-login-text.test.mjs` checks each
 * line is still in pi's source.
 */
export const OAUTH_LOGIN_TEXT: readonly { pi: string; key: MessageKey }[] = [
  // Choices of a sign-in method
  { pi: "Select {provider} login method:", key: "models.oauthText.selectMethod" },
  { pi: "Sign in to {provider}:", key: "models.oauthText.signInTo" },
  { pi: "Browser login (default)", key: "models.oauthText.browserLogin" },
  { pi: "Copy code login (headless)", key: "models.oauthText.copyCodeLogin" },
  { pi: "Device code login (headless)", key: "models.oauthText.deviceCodeLogin" },
  { pi: "Sign in with browser (recommended)", key: "models.oauthText.browserSignIn" },
  { pi: "Sign in with device code (when signing in from another device)", key: "models.oauthText.deviceCodeSignIn" },
  // What to paste
  { pi: "Complete login in your browser, or paste the authorization code / redirect URL here:", key: "models.oauthText.pasteCodeOrRedirect" },
  { pi: "Complete sign-in in your browser, or paste the authorization code / redirect URL here:", key: "models.oauthText.pasteCodeOrRedirect" },
  { pi: "Complete login in your browser, or paste the final redirect URL here:", key: "models.oauthText.pasteRedirect" },
  { pi: "Paste the code Anthropic shows after you sign in:", key: "models.oauthText.pasteAnthropicCode" },
  { pi: "Continue with Google in your browser. If the browser is on another machine, paste the final URL from its address bar here:", key: "models.oauthText.pasteGoogleRedirect" },
  { pi: "Continue in your browser. If the browser is on another machine, paste the final address from its address bar here:", key: "models.oauthText.pasteFinalAddress" },
  { pi: "Paste the authorization code", key: "models.oauthText.pasteCode" },
  { pi: "GitHub Enterprise URL/domain (blank for github.com)", key: "models.oauthText.githubEnterprise" },
  // Notices
  { pi: "Requests on the Google AI Ultra plan follow Google's Unpaid Services terms: Google may log and review prompts and responses.", key: "models.oauthText.googleUnpaidTerms" },
  { pi: "Unpaid Services terms", key: "models.oauthText.googleUnpaidTermsLink" },
  // Progress
  { pi: "Listening for {provider} OAuth callback on {url}", key: "models.oauthText.listening" },
  { pi: "Listening for OAuth callback on {url}", key: "models.oauthText.listening" },
  { pi: "Exchanging authorization code for tokens...", key: "models.oauthText.exchangingTokens" },
  { pi: "Exchanging authorization code for an API key...", key: "models.oauthText.exchangingApiKey" },
  { pi: "Finishing sign-in...", key: "models.oauthText.finishing" },
  { pi: "Enabling models...", key: "models.oauthText.enablingModels" },
  { pi: "Enabling Meta Model API access...", key: "models.oauthText.enablingMeta" },
];

const PARAM = /\{(\w+)\}/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** One line of `OAUTH_LOGIN_TEXT` as a whole-text pattern, with the names of its parts in order. */
function linePattern(pi: string): { pattern: RegExp; names: string[] } {
  const names: string[] = [];
  let source = "";
  let last = 0;
  for (const match of pi.matchAll(PARAM)) {
    source += escapeRegExp(pi.slice(last, match.index)) + "(.+?)";
    names.push(match[1]);
    last = match.index + match[0].length;
  }
  source += escapeRegExp(pi.slice(last));
  return { pattern: new RegExp(`^${source}$`, "s"), names };
}

const LINES = OAUTH_LOGIN_TEXT.map((line) => ({ ...line, ...linePattern(line.pi) }));

/** A line pi's sign-in sent, in the user's locale when Pi Web knows it, else as sent. */
export function localizeOAuthText(text: string, t: Translate): string {
  for (const line of LINES) {
    const match = line.pattern.exec(text);
    if (!match) continue;
    const params = Object.fromEntries(line.names.map((name, index) => [name, match[index + 1]]));
    return t(line.key, params);
  }
  return text;
}
