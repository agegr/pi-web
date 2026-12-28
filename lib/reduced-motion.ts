/**
 * The user asked the system for less motion: `prefers-reduced-motion: reduce`.
 * False on the server or where matchMedia is missing, so a server render keeps
 * the default and the first client paint can follow the system's choice.
 */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.matchMedia?.(REDUCED_MOTION_QUERY).matches === true;
  } catch {
    return false;
  }
}
