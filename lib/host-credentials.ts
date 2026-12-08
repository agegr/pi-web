// Names only: safe to import in the browser.
export const WEB_PASSWORD_VARIABLE = "PI_WEB_PASSWORD";
export const THINKING_TRANSLATION_VARIABLES = ["PI_WEB_BAIDU_APP_ID", "PI_WEB_BAIDU_SECRET"] as const;
const HOST_CREDENTIAL_VARIABLES: readonly string[] = [WEB_PASSWORD_VARIABLE, ...THINKING_TRANSLATION_VARIABLES];

export function isHostCredentialVariable(name: string, platform: NodeJS.Platform): boolean {
  return HOST_CREDENTIAL_VARIABLES.includes(platform === "win32" ? name.toUpperCase() : name);
}
