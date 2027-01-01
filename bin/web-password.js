"use strict";

// The password set in Settings or with `pi-web set-password`, in
// <agentDir>/pi-web-password. As it was typed, as pi keeps its API keys in
// auth.json, and not as a hash: browsers and phones stay signed in by it
// (lib/web-auth.ts), and the desktop apps hand over the one their phones use.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require("path");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getAgentDir } = require("./run-records");

/** WEB_PASSWORD_MIN_LENGTH in lib/phone-access/types.ts, which the page shows. */
const MIN_LENGTH = 8;

function getWebPasswordFile(env = process.env) {
  return path.join(getAgentDir(env), "pi-web-password");
}

/** The stored password, or "" when there is none. A file that cannot be read is an error: it must not read as no password. */
function readWebPassword(file = getWebPasswordFile()) {
  try {
    // Someone may have written it with an editor or `echo`.
    return fs.readFileSync(file, "utf8").replace(/\r?\n$/, "");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "";
    throw error;
  }
}

/** What is wrong with a new password, or null. */
function checkWebPassword(password) {
  if (password.length < MIN_LENGTH) return `The password needs at least ${MIN_LENGTH} characters.`;
  return /[\r\n\0]/.test(password) ? "The password cannot hold a line break." : null;
}

function writeWebPassword(password, file = getWebPasswordFile()) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    // Gone first: an existing file would keep its own mode.
    fs.rmSync(temp, { force: true });
    fs.writeFileSync(temp, password, { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

module.exports = { MIN_LENGTH, checkWebPassword, getWebPasswordFile, readWebPassword, writeWebPassword };
