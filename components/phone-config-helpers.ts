import { WEB_PASSWORD_MIN_LENGTH, type PhoneAccessNode, type PhoneAccessPhone } from "@/lib/phone-access/types";

/** Stands for a link in a translated sentence, which is then split around it. */
export const LINK_MARKER = "\u0000";

/** The text before and after the one marker in `sentence`. */
export function aroundMarker(sentence: string): [string, string] {
  const at = sentence.indexOf(LINK_MARKER);
  return at < 0 ? [sentence, ""] : [sentence.slice(0, at), sentence.slice(at + LINK_MARKER.length)];
}

export interface NetworkRowTexts {
  phone: string;
  direct: string;
  relayed: string;
  /** With `{name}`, the relaying node. */
  via: (name: string) => string;
  node: string;
  notConnected: string;
}

export interface NetworkRow {
  kind: "phone" | "node";
  name: string;
  way: string;
}

/** Phones, then nodes: a name, and how it is reached ("Direct · 12 ms", "Node · not connected"). */
export function networkRows(phones: PhoneAccessPhone[], nodes: PhoneAccessNode[], texts: NetworkRowTexts): NetworkRow[] {
  const time = (way: string, ms: number | null) => (ms ? `${way} · ${ms} ms` : way);
  return [
    ...phones.map(({ name, direct, ms, via }): NetworkRow => ({
      kind: "phone",
      name: name || texts.phone,
      way: direct ? time(texts.direct, ms) : via ? texts.via(via) : texts.relayed,
    })),
    ...nodes.map(({ name, connected, ms }): NetworkRow => ({
      kind: "node",
      name,
      way: connected ? time(texts.node, ms) : `${texts.node} · ${texts.notConnected}`,
    })),
  ];
}

/** Megabytes with one decimal, as a download's size and progress read. */
export function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

/** What keeps a new password from being saved, checked before the server does. */
export function passwordProblem(password: string, repeat: string): "too-short" | "mismatch" | null {
  if (password.length < WEB_PASSWORD_MIN_LENGTH) return "too-short";
  return password === repeat ? null : "mismatch";
}
