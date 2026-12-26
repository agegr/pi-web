import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { LoginCode, startLogin } from "./login.mjs";

test("a login code works once, for minutes, and not after a few guesses", () => {
  let now = 0;
  const code = new LoginCode(() => now);
  assert.equal(code.redeem("anything"), false, "none is shown yet");
  const first = code.current;
  assert.equal(code.current, first);
  assert.equal(code.redeem(first), true);
  assert.equal(code.redeem(first), false, "used");
  const second = code.current;
  assert.notEqual(second, first);
  now += 10 * 60_000;
  assert.equal(code.redeem(second), false, "expired");
  const third = code.current;
  for (let i = 0; i < 5; i++) assert.equal(code.redeem("x".repeat(third.length)), false);
  assert.equal(code.redeem(third), false, "guessed at too often");
});

test("a right code gets Pi Web's session cookie, a wrong one never reaches Pi Web", async () => {
  const asked = [];
  const web = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    asked.push(JSON.parse(body).password);
    if (asked.length === 1) return response.writeHead(429, { "Retry-After": "1" }).end("{}");
    response.writeHead(200, { "Set-Cookie": "pi_web_session=abc; Path=/; HttpOnly" }).end("{}");
  });
  await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
  after(() => {
    web.close();
    web.closeAllConnections();
  });
  const code = new LoginCode();
  const lines = [];
  const port = await startLogin({ code, webPort: web.address().port, password: "the password", log: (line) => lines.push(line) });
  const post = (body) => fetch(`http://127.0.0.1:${port}/`, { method: "POST", body });
  const shown = code.current;
  assert.equal((await post(JSON.stringify({ code: "wrong" }))).status, 401);
  assert.equal((await post("nonsense")).status, 502);
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 404);
  assert.deepEqual(asked, []);
  const right = await post(JSON.stringify({ code: shown }));
  assert.deepEqual(await right.json(), { cookies: ["pi_web_session=abc; Path=/; HttpOnly"] });
  assert.deepEqual(asked, ["the password", "the password"], "once more after the wait Pi Web asked for");
  assert.equal((await post(JSON.stringify({ code: shown }))).status, 401);
  assert.ok(!lines.join().includes("the password") && !lines.join().includes(shown));
});
