// Signs in a phone that has just scanned the code in Settings, so that nobody
// types the password on it. The code carries a login code; the Pi Web app hands
// it in through the gate (gate.ts) and gets a session, as with the password.
//
// A login code is good once, and for minutes: a photo of the page is worth no
// session later.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";

const SHOWN_MS = 10 * 60_000;
/** For a phone that scanned a code just before it went, and has yet to connect. */
const GRACE_MS = 2 * 60_000;
/** Nobody mistypes it, so a few wrong ones are someone guessing. */
const ATTEMPTS = 5;

export class LoginCode {
  #now: () => number;
  /** The one shown is the last; before it, one that went a moment ago. */
  #codes: { code: string; until: number }[] = [];
  #attempts = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  #valid() {
    return (this.#codes = this.#codes.filter(({ until }) => this.#now() < until));
  }

  /** The code to show: a new one when the last was used or has been there long enough. */
  get current(): string {
    const last = this.#valid().at(-1);
    if (last && last.until - this.#now() > GRACE_MS) return last.code;
    const code = randomBytes(16).toString("base64url");
    this.#codes.push({ code, until: this.#now() + SHOWN_MS + GRACE_MS });
    this.#attempts = ATTEMPTS;
    return code;
  }

  /** Whether this is a good code; it is used up then. */
  redeem(given: unknown): boolean {
    const right = this.#valid().find(({ code }) => {
      const [a, b] = [Buffer.from(String(given)), Buffer.from(code)];
      return a.length === b.length && timingSafeEqual(a, b);
    });
    if (right) this.#codes = this.#codes.filter((code) => code !== right);
    else if (--this.#attempts <= 0) this.#codes = [];
    return right !== undefined;
  }
}

/**
 * Answers the connections the gate hands it: a sign-in, or a phone that has
 * connected, says which one it is and gets what `settings` returns. `signIn`
 * makes the session's cookies, as Set-Cookie lines.
 */
export function loginServer({ code, signIn, log, settings }: {
  code: LoginCode;
  signIn: () => string[];
  log: (line: string) => void;
  settings: (phone: { address?: unknown; name?: unknown }) => unknown;
}): Server {
  return createServer(async (request, response) => {
    const answer = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    try {
      if (request.method !== "POST" || !["/", "/settings"].includes(request.url ?? "")) return answer(404, {});
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (text.length > 256) return answer(413, {});
      }
      const given = JSON.parse(text) ?? {};
      if (request.url === "/settings") return answer(200, settings(given));
      if (!code.redeem(given.code)) {
        log("phone sign-in: wrong or expired code");
        return answer(401, {});
      }
      answer(200, { cookies: signIn() });
      log("phone signed in");
    } catch (error) {
      log(`phone sign-in: ${(error as Error).message}`);
      if (!response.headersSent) answer(502, {});
    }
  });
}
