// Tries the remote desktop out of this checkout, beside the Pi Web you use: a server of its own on
// port 30142 with a data folder of its own (.trial/ here). Ctrl+C ends all of it.
//
//   node try.mjs           on this computer
//   node try.mjs --phone   on a phone too: turns phone access on with the installed Pi Web's EasyTier;
//                          Settings › Phone access has the code for the Pi Web app for Android
//
// macOS asks for its permissions in the name of the app this runs in, such as Terminal.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openInBrowser } from "../../bin/browser-opener.js";
import { driverFile, soundFile } from "./programs.mjs";
import { build, start } from "./test/server.mjs";

const here = import.meta.dirname;
const trial = join(here, ".trial");
const port = process.env.PORT || "30142";
const withPhone = process.argv.includes("--phone");
const core = process.env.PI_WEB_PHONE_CORE ||
  (process.platform === "darwin" ? "/Applications/Pi Web.app/Contents/Resources/payload/easytier/easytier-core" : "");

function fail(why) {
  console.error(why);
  process.exit(1);
}
function need(file, how) {
  if (!existsSync(file)) fail(`${file} is missing: ${how}`);
}

// Whoever opens this Pi Web has the desktop and the agent.
const host = process.env.PI_REMOTE_DESKTOP_HOST || "127.0.0.1";
const password = process.env.PI_WEB_PASSWORD || (withPhone ? randomBytes(9).toString("base64url") : "");
if (!password && host !== "127.0.0.1" && host !== "localhost") fail(`Set PI_WEB_PASSWORD to listen on ${host}: without one, anyone who reaches it controls this computer.`);

need(driverFile(), "run npm run driver here");
need(soundFile(), "run npm run driver here");
need(join(here, "dist/desktop.mjs"), "run npm install and npm run bundle here");
if (withPhone && !core) fail("Set PI_WEB_PHONE_CORE to the installed easytier-core.exe");
if (withPhone) need(core, "set PI_WEB_PHONE_CORE to the installed easytier-core executable");

const children = [];
let isStopping = false;
function stop() {
  if (isStopping) return;
  isStopping = true;
  for (const child of children) child.kill("SIGTERM");
  setTimeout(() => process.exit(0), 3500);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);
function endsWith(child) {
  children.push(child);
  child.once("exit", stop);
}

try {
  build();
} catch (error) {
  fail(error.message);
}
const advertisedHost = process.env.PI_REMOTE_DESKTOP_ADVERTISE || (host === "0.0.0.0" ? "127.0.0.1" : host);
const server = start({ folder: trial, port, host, advertisedHost, env: { PI_WEB_PASSWORD: password, ...(withPhone ? { PI_WEB_EASYTIER: core } : {}) } });
endsWith(server.child);
await server.ready.catch((error) => {
  if (!isStopping) console.error(error.message);
  stop();
});

if (withPhone && !isStopping) {
  const response = await fetch(`http://127.0.0.1:${port}/api/phone-access`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`pi:${password}`).toString("base64")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action: "enable" }),
  });
  if (!response.ok) console.error(`Phone access did not turn on: ${(await response.json()).error}`);
}
if (!isStopping) {
  console.log(`\nPi Web:   ${server.page}${password && `\nPassword: ${password}  (user name: pi)`}\nSend /desktop there. Ctrl+C ends it.`);
  if (withPhone) console.log("Phone:    scan the code in Settings › Phone access");
  if (!process.env.NO_OPEN) openInBrowser(server.page);
}
