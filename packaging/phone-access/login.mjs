// Signs in a phone that has just scanned the setup page's code, so that nobody
// types the password on it. The code carries a login code besides the network's
// configuration; the Pi Web app hands it in through the tunnel and gets a
// session, which this process obtains with the password as a browser would.
//
// A login code is good once, and for minutes: a photo of the page is worth
// nothing later. The EasyTier app takes the line for a comment, and its users
// type the password.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const LIFETIME_MS = 10 * 60_000;
/** Nobody mistypes it, so a few wrong ones are someone guessing. */
const ATTEMPTS = 5;

export class LoginCode {
  #now;
  #code = null;
  #expires = 0;
  #attempts = 0;

  constructor(now = Date.now) {
    this.#now = now;
  }

  /** The code to show: a new one when the last was used or has expired. */
  get current() {
    if (!this.#code || this.#now() >= this.#expires) {
      this.#code = randomBytes(16).toString("base64url");
      this.#expires = this.#now() + LIFETIME_MS;
      this.#attempts = ATTEMPTS;
    }
    return this.#code;
  }

  /** Whether this is the code shown; it is then used up. */
  redeem(given) {
    if (!this.#code || this.#now() >= this.#expires) return false;
    const [a, b] = [Buffer.from(String(given)), Buffer.from(this.#code)];
    const right = a.length === b.length && timingSafeEqual(a, b);
    if (right || --this.#attempts <= 0) this.#code = null;
    return right;
  }
}

/** The line in the page's code that the Pi Web app reads. */
export const loginLine = (port, code) => `# pi-web-login = ${port} ${code}\n`;

/** Listens on 127.0.0.1, where the tunnel's connections arrive; resolves to its port. */
export async function startLogin({ code, webPort, password, log }) {
  const server = createServer(async (request, response) => {
    const answer = (status, body) => response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    try {
      if (request.method !== "POST" || request.url !== "/") return answer(404, {});
      let text = "";
      for await (const chunk of request) {
        text += chunk;
        if (text.length > 256) return answer(413, {});
      }
      if (!code.redeem(JSON.parse(text).code)) {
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
      log(`phone sign-in: ${error.message}`);
      if (!response.headersSent) answer(502, {});
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  server.unref();  // The setup page's server is what keeps the process.
  return server.address().port;
}
