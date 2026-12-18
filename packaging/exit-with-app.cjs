"use strict";

// Preloaded (`node -r`) into bin/pi-web.js by the desktop apps (Pi Web.app,
// Pi Web.exe), in that process only. The app stops the server on Quit, but an
// app that crashes or is force-quit would leave pi-web.js serving on, with no
// menu left to stop it, and on the network if access from other devices was
// on. Once the app is gone, stop: SIGTERM, which pi-web.js forwards to Next.js
// on macOS; on Windows it ends node.exe, and next-server goes with node's job.
//
// The app passes its own pid. Reading process.ppid here instead would read 1
// on macOS when the app was gone before this ran, and then never see it go.
// Gone is either sign: macOS hands an orphan to launchd (its ppid changes);
// Windows keeps the dead parent's pid, so there the pid's process must exist.
// On Windows this backs up the launcher's kill-on-close job.
const appPid = Number(process.env.PI_WEB_APP_PID);
// For this process alone, not for Next.js and what it starts.
delete process.env.PI_WEB_APP_PID;

function exists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The app is gone: no longer this process's parent, or no process at all. */
function appGone(pid, ppid = process.ppid, isRunning = exists) {
  return ppid !== pid || !isRunning(pid);
}

module.exports = { appGone };

if (Number.isSafeInteger(appPid) && appPid > 0) {
  const check = () => {
    if (appGone(appPid)) process.kill(process.pid, "SIGTERM");
  };
  check();
  setInterval(check, 1_000).unref();
}
