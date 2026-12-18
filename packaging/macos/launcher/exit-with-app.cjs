"use strict";

// Preloaded (`node -r`) into bin/pi-web.js by Pi Web.app, in that process
// only. The app stops the server on Quit, but a force-quit or crash of the app
// leaves pi-web.js to launchd, serving on with no Dock icon to stop it. Once
// the app is gone, stop the way a Quit would: SIGTERM, which pi-web.js
// forwards to Next.js.
const appPid = process.ppid;

setInterval(() => {
  if (process.ppid !== appPid) process.kill(process.pid, "SIGTERM");
}, 1_000).unref();
