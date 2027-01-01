"use strict";

// `pi-web set-password`: for a computer without a browser, for a forgotten
// password, and for the desktop apps' menu. A running server reads the new one
// with its next request (lib/web-password.ts).

// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require("fs");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { checkWebPassword, getWebPasswordFile, readWebPassword, writeWebPassword } = require("./web-password");

/** One line typed on the terminal, which does not show it. */
function askHidden(question, input = process.stdin, output = process.stderr) {
  return new Promise((resolve, reject) => {
    let typed = "";
    output.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    const finish = (settle) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      settle();
    };
    const onData = (text) => {
      for (const key of text) {
        if (key === "\r" || key === "\n") return finish(() => resolve(typed));
        if (key === "\u0003" || key === "\u0004") return finish(() => reject(new Error("Cancelled.")));
        if (key === "\u007f" || key === "\b") typed = [...typed].slice(0, -1).join("");
        else if (key >= " ") typed += key;
      }
    };
    input.on("data", onData);
    input.resume();
  });
}

async function setPassword({ check = false } = {}, {
  file = getWebPasswordFile(),
  input = process.stdin,
  ask = askHidden,
  env = process.env,
  log = console.log,
  error = console.error,
} = {}) {
  const isSet = readWebPassword(file) !== "";
  if (check) {
    log(isSet ? "A password is set." : "No password is set.");
    return isSet ? 0 : 1;
  }

  let password;
  if (input.isTTY) {
    password = await ask("New password: ");
    const problem = checkWebPassword(password);
    if (problem) {
      error(problem);
      return 1;
    }
    if (await ask("Repeat it: ") !== password) {
      error("The two passwords differ.");
      return 1;
    }
  } else {
    password = fs.readFileSync(input.fd, "utf8").replace(/^\uFEFF|\r?\n$/g, "");
    const problem = checkWebPassword(password);
    if (problem) {
      error(problem);
      return 1;
    }
  }
  writeWebPassword(password, file);
  log("Password saved. Running Pi Web servers ask for it from now on.");
  if (env.PI_WEB_PASSWORD) log("A server started with PI_WEB_PASSWORD asks for that one instead.");
  return 0;
}

module.exports = { setPassword };
