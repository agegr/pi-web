// Signs in a phone that has just scanned the setup page's code, so that nobody
// types the password on it. The code carries a login code; the Pi Web app hands
// it in through the gate (gate.mjs) and gets a session, which this process
// obtains with the password as a browser would.
//
// A login code is good once, and for minutes: a photo of the page is worth no
// session later.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const SHOWN_MS = 10 * 60_000;
/** For a phone that scanned a code just before it went, and has yet to connect. */
const GRACE_MS = 2 * 60_000;
/** Nobody mistypes it, so a few wrong ones are someone guessing. */
const ATTEMPTS = 5;

export class LoginCode {
  #now;
  /** The one shown is the last; before it, one that went a moment ago. */
  #codes = [];
  #attempts = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  #valid() {
    return (this.#codes = this.#codes.filter(({ until }) => this.#now() < until));
  }

  /** The code to show: a new one when the last was used or has been there long enough. */
  get current() {
    const last = this.#valid().at(-1);
    if (last && last.until - this.#now() > GRACE_MS) return last.code;
    const code = randomBytes(16).toString("base64url");
    this.#codes.push({ code, until: this.#now() + SHOWN_MS + GRACE_MS });
    this.#attempts = ATTEMPTS;
    return code;
  }

  /** The code, now used up, if this is a good one; or null. */
  redeem(given) {
    const right = this.#valid().find(({ code }) => {
      const [a, b] = [Buffer.from(String(given)), Buffer.from(code)];
      return a.length === b.length && timingSafeEqual(a, b);
    });
    if (right) this.#codes = this.#codes.filter((code) => code !== right);
    else if (--this.#attempts <= 0) this.#codes = [];
    return right ?? null;
  }

  /** It got nobody in after all: good again, for as long as it was. */
  restore(code) {
    this.#codes.unshift(code);
  }
}

/**
 * Answers the connections the gate hands it: a sign-in, or a phone that has
 * connected, says which one it is and gets what `settings` returns.
 */
export function loginServer({ code, webPort, password, log, settings }) {
  return createServer(async (request, response) => {
    const answer = (status, body) => response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    let used = null;
    try {
      if (request.method !== "POST" || !["/", "/settings"].includes(request.url)) return answer(404, {});
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (text.length > 256) return answer(413, {});
      }
      const given = JSON.parse(text);
      if (request.url === "/settings") return answer(200, settings(given));
      used = code.redeem(given.code);
      if (!used) {
        log("phone sign-in: wrong or expired code");
        return answer(401, {});
      }
      const signIn = () => fetch(`http://127.0.0.1:${webPort}/api/web-auth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      let signedIn = await signIn();
      // Someone just mistyped the password: Pi Web makes everyone wait a little.
      const wait = Number(signedIn.headers.get("retry-after"));
      if (signedIn.status === 429 && wait <= 5) {
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        signedIn = await signIn();
      }
      const cookies = signedIn.headers.getSetCookie();
      if (!signedIn.ok || !cookies.length) throw new Error(`Pi Web answered ${signedIn.status}`);
      log("phone signed in");
      return answer(200, { cookies });
    } catch (error) {
      if (used) code.restore(used);
      log(`phone sign-in: ${error.message}`);
      if (!response.headersSent) answer(502, {});
    }
  });
}
