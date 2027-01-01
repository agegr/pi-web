import assert from "node:assert/strict";
import { createServer } from "node:http";
import { request } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { after, test } from "node:test";
import { connect } from "node:tls";
import { X509Certificate } from "node:crypto";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { WEB_PROTOCOL, gateCertificate, gatePin, newGateKey, startGate } = await jiti.import("./gate.ts");
const { LoginCode, loginServer } = await jiti.import("./login.ts");

test("a login code works once, for minutes, and not after a few guesses", () => {
  let now = 0;
  const code = new LoginCode(() => now);
  assert.equal(code.redeem("anything"), false, "none is shown yet");
  const first = code.current;
  assert.equal(code.current, first);
  assert.ok(code.redeem(first));
  assert.equal(code.redeem(first), false, "used");
  const second = code.current;
  assert.notEqual(second, first);
  now += 10 * 60_000;
  const third = code.current;
  assert.notEqual(third, second, "shown long enough");
  now += 60_000;
  assert.ok(code.redeem(second), "scanned just before it went");
  assert.equal(code.current, third);
  for (let i = 0; i < 5; i++) assert.equal(code.redeem("x".repeat(third.length)), false);
  assert.equal(code.redeem(third), false, "guessed at too often");
  const last = code.current;
  now += 12 * 60_000;
  assert.equal(code.redeem(last), false, "expired");
});

/** Pi Web, a gate before it, and a phone that asks it to sign in or for a page. */
async function gate(answer) {
  const web = createServer(answer);
  await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
  const code = new LoginCode();
  const lines = [];
  const key = newGateKey();
  const webPort = web.address().port;
  const { port, close } = await startGate({ key, port: null, webPort, login: loginServer({ code, signIn: () => ["pi_web_session_http=abc; Path=/; HttpOnly"], log: (line) => lines.push(line), settings: (phone) => ({ phone, nodes: ["node.example.com"] }) }) });
  after(() => {
    close();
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

test("a right code gets a session, once; Pi Web is not asked", async () => {
  const { code, lines, send } = await gate(() => assert.fail("nothing reaches Pi Web"));
  const shown = code.current;
  const phone = { address: "10.177.1.2", name: "手机" };
  assert.deepEqual(await send(JSON.stringify(phone), "POST", "/settings"), { status: 200, body: { phone, nodes: ["node.example.com"] } }, "needs no code");
  assert.equal((await send(JSON.stringify({ code: shown }), "POST", "/other")).status, 404);
  assert.equal((await send(JSON.stringify({ code: "wrong" }))).status, 401);
  assert.equal((await send("nonsense")).status, 502);
  assert.equal((await send(undefined, "GET")).status, 404);
  assert.deepEqual(await send(JSON.stringify({ code: shown })), { status: 200, body: { cookies: ["pi_web_session_http=abc; Path=/; HttpOnly"] } });
  assert.equal((await send(JSON.stringify({ code: shown }))).status, 401);
  assert.ok(!lines.join().includes(shown));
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
  const login = loginServer({ code: new LoginCode(), signIn: () => [], log() {}, settings() {} });
  const moved = await startGate({ key, port: taken, webPort, login });
  assert.ok(moved.port !== taken && moved.port >= 20_000 && moved.port < 30_000);
  moved.close();
  await new Promise((resolve) => other.close(resolve));
  const kept = await startGate({ key, port: taken, webPort, login });
  assert.equal(kept.port, taken);
  kept.close();
});
