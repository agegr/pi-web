import type { ReactNode } from "react";

/**
 * The eye and struck-through eye of a password reveal toggle. One 24 grid,
 * stroked with `currentColor`, so the button's color decides how they look.
 * Decorative: the reveal button owns the accessible name.
 */
function PasswordIcon({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/** An open eye: the secret is hidden, activate to show it. */
export function EyeIcon({ size = 16 }: { size?: number }) {
  return (
    <PasswordIcon size={size}>
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12Z" />
      <circle cx="12" cy="12" r="3" />
    </PasswordIcon>
  );
}

/** A struck-through eye: the secret is shown, activate to hide it. */
export function EyeOffIcon({ size = 16 }: { size?: number }) {
  return (
    <PasswordIcon size={size}>
      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20C7 20 2.73 16.89 1 12a18.45 18.45 0 0 1 5.06-6.94" />
      <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c5 0 9.27 3.11 11 8a18.5 18.5 0 0 1-2.16 3.19" />
      <path d="M14.12 14.12A3 3 0 0 1 9.88 9.88" />
      <path d="M1 1l22 22" />
    </PasswordIcon>
  );
}
