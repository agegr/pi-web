// Once per computer, before the server starts: the password and the phone
// network that the desktop apps kept for themselves until pi-web had both go to
// pi's agent folder, where `pi-web` from npm finds them too. The old files stay
// for an older app, and what is in the new place already wins.
//
//   node move-old-settings.cjs <pi-web.js> <old phone-access.json> <phone switch: on | off>
//
// The old password comes on stdin, empty when there is none. exit 0: moved.

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require("node:fs");
const path = require("node:path");

const [cli, oldPhoneFile, phoneSwitch] = process.argv.slice(2);
const { getWebPasswordFile, readWebPassword, writeWebPassword } = require(path.join(path.dirname(cli), "web-password.js"));

const password = fs.readFileSync(0, "utf8").replace(/^\uFEFF/, "");
// Asked for from now on, whatever the switches said: someone set it.
if (password && !readWebPassword()) writeWebPassword(password);

// As in lib/phone-access/network.ts: next to the password.
const phoneFile = path.join(path.dirname(getWebPasswordFile()), "pi-web-phone-access.json");
if (!fs.existsSync(phoneFile)) {
  let network = {};
  try {
    network = JSON.parse(fs.readFileSync(oldPhoneFile, "utf8")) ?? {};
  } catch (error) {
    // Damaged, it holds no key to keep. Unreadable, it does: try again at the next start.
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  // The switch counted only next to a password.
  const enabled = phoneSwitch === "on" && password !== "";
  if (enabled || network.networkSecret) {
    fs.mkdirSync(path.dirname(phoneFile), { recursive: true });
    const temp = `${phoneFile}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify({ ...network, enabled }, null, 2)}\n`, { mode: 0o600, flush: true });
    fs.renameSync(temp, phoneFile);
  }
}
