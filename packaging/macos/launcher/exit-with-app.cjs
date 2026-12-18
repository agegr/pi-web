"use strict";

// Preloaded (`node -r`) into bin/pi-web.js by Pi Web.app, in that process
// only. The app stops the server on Quit, but a force-quit or crash of the app
// leaves pi-web.js to launchd, serving on with no menu bar item to stop it.
// Once the app is gone, stop the way a Quit would: SIGTERM, which pi-web.js
// forwards to Next.js.
//
// The app passes its own pid. Reading process.ppid here instead would read 1
// when the app was gone before this ran, and then never see it go.
const appPid = Number(process.env.PI_WEB_APP_PID);
// For this process alone, not for Next.js and what it starts.
delete process.env.PI_WEB_APP_PID;

if (Number.isSafeInteger(appPid) && appPid > 0) {
  const check = () => {
    if (process.ppid !== appPid) process.kill(process.pid, "SIGTERM");
  };
  check();
  setInterval(check, 1_000).unref();
}
