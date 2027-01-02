"use strict";

// Runs Next's CLI with the `x-prerender-revalidate` request header dropped.
// Every production start goes through here (bin/pi-web.js, `npm start`,
// `npm run start:lan`).
//
// Next skips proxy.ts, and with it the password and the Host/Origin checks,
// for a request whose header carries the build's preview mode id. That id is in
// every published build, so anyone can read it. Pi Web never uses on-demand
// revalidation, so no request needs the header. Replacing the id at startup
// instead would need a writable install, which a container with its own `user:`
// or a read-only root, and a global npm install by root, do not have.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require("http");

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, request, ...rest) {
  if (event === "request" || event === "upgrade") {
    delete request.headers["x-prerender-revalidate"];
  }
  return emit.call(this, event, request, ...rest);
};

// `npm run start:lan` has no bin/pi-web.js to say where the server listens (lib/bind-address.ts).
const hostname = process.argv[process.argv.indexOf("-H") + 1];
if (process.argv.includes("-H") && hostname) process.env.PI_WEB_HOSTNAME = hostname;

// Node.js closes a connection 5 s after its last request. The page's poll keeps one
// open, but opening a session asks for several things at once, and each of the others
// then pays for a new one: a round trip more from a phone. Chromium keeps an unused
// one for 5 minutes; a little longer here, so that the browser is the one to close it.
const KEEP_ALIVE = "--keepAliveTimeout";
if (process.argv[2] === "start" && !process.argv.some((arg) => arg.split("=")[0] === KEEP_ALIVE)) {
  process.argv.push(KEEP_ALIVE, "330000");
}

// eslint-disable-next-line @typescript-eslint/no-require-imports
require("next/dist/bin/next");
