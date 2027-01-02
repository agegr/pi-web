/** What Settings › Phone access is told. Client-safe: types and constants only. */

/** The Android app's latest release. */
export const ANDROID_APP_URL = "https://github.com/agegr/pi-web-android/releases/latest";

/** At least this long: short enough to type on a phone, and wrong ones are throttled (lib/auth-throttle.ts). */
export const WEB_PASSWORD_MIN_LENGTH = 8;

export type PhoneAccessState =
  /** The switch is off. */
  | "off"
  /** On its way: no node has answered yet. */
  | "starting"
  /** No node answers. */
  | "offline"
  /** Ready; no phone is connected. */
  | "waiting"
  | "connected"
  /** easytier-core does not run; it is tried again. `failure` says why. */
  | "failed"
  /** The switch is on, but another running Pi Web with the same key has it. `port` is that one's, if known. */
  | "elsewhere"
  /** The switch is on, but there is no password (an environment variable that is gone, say). */
  | "no-password"
  /** The switch is on, but easytier-core is missing (a new version of it is needed, say). */
  | "no-easytier";

export interface PhoneAccessPhone {
  /** What the phone calls itself; null when only EasyTier knows it. */
  name: string | null;
  direct: boolean;
  /** There and back, only for a direct way that has been measured. */
  ms: number | null;
  /** The node that relays, when it is known. */
  via: string | null;
}

export interface PhoneAccessNode {
  name: string;
  connected: boolean;
  ms: number | null;
}

export interface EasyTierStatus {
  version: string;
  /** Ready to run: downloaded, or named by PI_WEB_EASYTIER (the desktop apps bundle it). */
  ready: boolean;
  /** What a download takes, in bytes; null where Pi Web offers none for this system. */
  downloadSize: number | null;
  /** Where the download comes from, for a user who fetches it by hand. */
  downloadUrl: string | null;
  /** A running download; `received` of `downloadSize` bytes. */
  downloading: { received: number } | null;
  /** Why the last download failed. */
  error: string | null;
}

export interface PhoneAccessStatus {
  /** The switch, as it is stored. */
  enabled: boolean;
  state: PhoneAccessState;
  /** With "elsewhere". */
  port: number | null;
  /** With "failed". */
  failure: string | null;
  /** False when Pi Web listens where the tunnel cannot reach it (-H with one address of the network). */
  available: boolean;
  /** Whether a password is set, and by whom. "environment" cannot be changed here. */
  password: "none" | "stored" | "environment";
  easytier: EasyTierStatus;
  phones: PhoneAccessPhone[];
  nodes: PhoneAccessNode[];
  defaultNodes: string[];
  /** Changes with what GET /api/phone-access/code answers; null while there is no code to show. */
  codeId: string | null;
}

/** A code to scan: one path of dark squares on a white `size` × `size` field, quiet zone included. */
export interface QrCode {
  size: number;
  path: string;
}

/** Holds the network's key: shown, never stored. */
export interface PhoneAccessCode {
  codeId: string;
  /** Where the phone gets the Pi Web app: for its camera. */
  install: QrCode;
  /** For the Pi Web app. It signs the phone in, once. */
  app: QrCode;
  /** What that one says, for packaging/phone-access/e2e.mjs, which cannot scan. */
  appText: string;
  /** The EasyTier app's configuration, as a code and as text. */
  config: QrCode;
  configText: string;
  /** What the EasyTier app's users open on the phone. */
  address: string;
}
