import assert from "node:assert/strict";
import { createServer } from "node:http";
import { request } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { after, test } from "node:test";
import { connect } from "node:tls";
import { X509Certificate } from "node:crypto";

import { WEB_PROTOCOL, gateCertificate, gatePin, newGateKey, startGate } from "./gate.mjs";
import { LoginCode, loginServer } from "./login.mjs";

test("a login code works once, for minutes, and not after a few guesses", () => {
  let now = 0;
  const code = new LoginCode(() => now);
  assert.equal(code.redeem("anything"), null, "none is shown yet");
  const first = code.current;
  assert.equal(code.current, first);
  assert.ok(code.redeem(first));
  assert.equal(code.redeem(first), null, "used");
  const second = code.current;
  assert.notEqual(second, first);
  now += 10 * 60_000;
  const third = code.current;
  assert.notEqual(third, second, "shown long enough");
  now += 60_000;
  const used = code.redeem(second);
  assert.ok(used, "scanned just before it went");
  assert.equal(code.current, third);
  code.restore(used);
  assert.equal(code.current, third);
  assert.ok(code.redeem(second), "it had got nobody in");
  code.restore(used);
  now += 60_000;
  assert.equal(code.redeem(second), null, "expired");
  for (let i = 0; i < 4; i++) assert.equal(code.redeem("x".repeat(third.length)), null);
  assert.equal(code.redeem(third), null, "guessed at too often");
});

/** Pi Web, a gate before it, and a phone that asks it to sign in or for a page. */
async function gate(answer) {
  const web = createServer(answer);
  await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
  const code = new LoginCode();
  const lines = [];
  const key = newGateKey();
  const webPort = web.address().port;
  const port = await startGate({ key, webPort, login: loginServer({ code, webPort, password: "the password", log: (line) => lines.push(line), settings: (phone) => ({ phone, nodes: ["node.example.com"] }) }) });
  after(() => {
    web.close();
    web.closeAllConnections();
  });
  const send = (body, method = "POST", path = "/") => new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, method, path, rejectUnauthorized: false, agent: false }, async (response) => {
      let text = "";
      for await (const chunk of response) text += chunk;
      resolve({ status: response.statusCode, body: JSON.parse(text) });
    }).once("error", reject);
    sent.end(body);
  });
  return { code, lines, key, port, webPort, send };
}

test("a right code gets Pi Web's session cookie, a wrong one never reaches Pi Web", async () => {
  const asked = [];
  const { code, lines, send } = await gate(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    asked.push(JSON.parse(body).password);
    if (asked.length === 1) return response.writeHead(429, { "Retry-After": "60" }).end("{}");
    if (asked.length === 2) return response.writeHead(429, { "Retry-After": "1" }).end("{}");
    response.writeHead(200, { "Set-Cookie": "pi_web_session=abc; Path=/; HttpOnly" }).end("{}");
  });
  const shown = code.current;
  const phone = { address: "10.177.1.2", name: "手机" };
  assert.deepEqual(await send(JSON.stringify(phone), "POST", "/settings"), { status: 200, body: { phone, nodes: ["node.example.com"] } }, "needs no code");
  assert.equal((await send(JSON.stringify({ code: shown }), "POST", "/other")).status, 404);
  assert.equal((await send(JSON.stringify({ code: "wrong" }))).status, 401);
  assert.equal((await send("nonsense")).status, 502);
  assert.equal((await send(undefined, "GET")).status, 404);
  assert.deepEqual(asked, []);
  assert.equal((await send(JSON.stringify({ code: shown }))).status, 502, "Pi Web makes everyone wait");
  assert.deepEqual(await send(JSON.stringify({ code: shown })), { status: 200, body: { cookies: ["pi_web_session=abc; Path=/; HttpOnly"] } });
  assert.deepEqual(asked, Array(3).fill("the password"), "once more after the short wait Pi Web asked for");
  assert.equal((await send(JSON.stringify({ code: shown }))).status, 401);
  assert.ok(!lines.join().includes("the password") && !lines.join().includes(shown));
});

test("the gate proves which computer it is, and carries Pi Web as it comes", async () => {
  const { key, port, webPort } = await gate((request, response) => {
    response.write(`first ${request.headers.host};`);
    setTimeout(() => response.end("then"), 300);
  });
  const parsed = new X509Certificate(gateCertificate(key));
  assert.ok(parsed.verify(parsed.publicKey));
  assert.match(parsed.raw.toString("hex"), /^3082....3081..a003020102/, "lengths in their shortest form, or Android refuses it");
  assert.equal(gatePin(parsed.publicKey.export({ type: "spki", format: "pem" })), gatePin(key));
  assert.notEqual(gatePin(newGateKey()), gatePin(key));

  const phone = connect({ host: "127.0.0.1", port, ALPNProtocols: [WEB_PROTOCOL], rejectUnauthorized: false });
  await new Promise((resolve, reject) => phone.once("secureConnect", resolve).once("error", reject));
  assert.ok(phone.getPeerX509Certificate().publicKey.equals(parsed.publicKey));
  phone.write("GET / HTTP/1.1\r\nHost: 127.0.0.1:30141\r\nConnection: close\r\n\r\n");
  const chunks = [];
  for await (const chunk of phone) chunks.push(String(chunk));
  assert.match(chunks[0], /first 127\.0\.0\.1:30141;/);
  assert.ok(!chunks[0].includes("then"), "nothing waits for the end");
  assert.match(chunks.join(""), /then/);

  // Phones keep the port; one that is taken makes way for another.
  const other = createTcpServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => other.once("listening", resolve));
  const { port: taken } = other.address();
  const login = loginServer({ code: new LoginCode(), webPort, password: "", log() {} });
  const moved = await startGate({ key, port: taken, webPort, login });
  assert.ok(moved !== taken && moved >= 20_000 && moved < 30_000);
  await new Promise((resolve) => other.close(resolve));
  assert.equal(await startGate({ key, port: taken, webPort, login }), taken);
});
