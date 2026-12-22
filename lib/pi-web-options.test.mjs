import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { getHelpText, parseLaunchOptions, serverEnvironment } = require("../bin/pi-web-options.js");
const cliPath = fileURLToPath(new URL("../bin/pi-web.js", import.meta.url));

test("opens the browser by default", () => {
  assert.deepEqual(parseLaunchOptions([], {}), {
    help: false,
    port: "30141",
    hostname: "127.0.0.1",
    openBrowser: true,
  });
});

test("supports --help and -h without starting the server", () => {
  assert.deepEqual(parseLaunchOptions(["--help"], {}), { help: true });
  assert.deepEqual(parseLaunchOptions(["-h"], {}), { help: true });
  assert.match(getHelpText(), /Usage: pi-web/);
  assert.match(getHelpText(), /--port/);
  assert.match(getHelpText(), /--hostname/);
  assert.match(getHelpText(), /--no-open/);
  assert.match(getHelpText(), /PI_WEB_SKIP_VERSION_CHECK/);
  assert.match(getHelpText(), /PI_WEB_IDLE_TIMEOUT_MS/);
  assert.match(getHelpText(), /PI_WEB_APP_NAME/);
  assert.match(getHelpText(), /PI_WEB_PORT/);
});

test("prefers PI_WEB_PORT over legacy PORT", () => {
  assert.equal(parseLaunchOptions([], { PI_WEB_PORT: "4001", PORT: "4002" }).port, "4001");
  assert.equal(parseLaunchOptions(["--port", "4003"], { PI_WEB_PORT: "4001" }).port, "4003");
});

test("serverEnvironment preserves whether the user supplied PORT", () => {
  assert.deepEqual(serverEnvironment({ PORT: "4000", PI_WEB_LAUNCHER_IPC: "0" }), {
    PORT: "4000",
    PI_WEB_ORIGINAL_PORT: "4000",
    PI_WEB_ORIGINAL_PORT_PRESENT: "1",
    PI_WEB_LAUNCHER_IPC: "1",
  });
  assert.deepEqual(serverEnvironment({}), { PI_WEB_LAUNCHER_IPC: "1" });
  assert.deepEqual(serverEnvironment({ Port: "4000" }), {
    Port: "4000",
    PI_WEB_ORIGINAL_PORT: "4000",
    PI_WEB_ORIGINAL_PORT_PRESENT: "1",
    PI_WEB_LAUNCHER_IPC: "1",
  });
});

test("rejects unknown options with a help hint", () => {
  assert.throws(
    () => parseLaunchOptions(["--unknown-flag"], {}),
    /Use --help to see available options/,
  );
});

test("rejects unexpected positional arguments", () => {
  assert.throws(
    () => parseLaunchOptions(["start"], {}),
    /Unexpected argument/,
  );
});

test("CLI writes help and parse errors before exiting", () => {
  const help = spawnSync(process.execPath, [cliPath, "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Usage: pi-web/);
  assert.match(help.stdout, /PI_WEB_APP_NAME/);

  const invalid = spawnSync(process.execPath, [cliPath, "--unknown-flag"], {
    encoding: "utf8",
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Use --help to see available options/);
});

test("supports the no-open CLI option", () => {
  assert.equal(parseLaunchOptions(["--no-open"], {}).openBrowser, false);
});

test("supports truthy PI_WEB_NO_OPEN values", () => {
  for (const value of ["1", "true", "TRUE", "yes", "on"]) {
    assert.equal(parseLaunchOptions([], { PI_WEB_NO_OPEN: value }).openBrowser, false);
  }
});

test("does not disable browser opening for false PI_WEB_NO_OPEN values", () => {
  for (const value of ["0", "false", "off", ""]) {
    assert.equal(parseLaunchOptions([], { PI_WEB_NO_OPEN: value }).openBrowser, true);
  }
});

test("preserves port and hostname options", () => {
  assert.deepEqual(
    parseLaunchOptions(["-p", "8080", "-H", "0.0.0.0"], {}),
    {
      help: false,
      port: "8080",
      hostname: "0.0.0.0",
      openBrowser: true,
    },
  );
});

test("rejects port values that could inject cmd arguments", () => {
  assert.throws(
    () => parseLaunchOptions(["-p", "30141&whoami"], {}),
    /Port must be a non-negative integer/,
  );
  assert.throws(
    () => parseLaunchOptions([], { PORT: "30141&whoami" }),
    /Port must be a non-negative integer/,
  );
});

test("supports PI_WEB_HOSTNAME without trusting the ambient system HOSTNAME", () => {
  assert.equal(
    parseLaunchOptions([], { HOSTNAME: "container-id" }).hostname,
    "127.0.0.1",
  );
  assert.equal(
    parseLaunchOptions([], { PI_WEB_HOSTNAME: "0.0.0.0" }).hostname,
    "0.0.0.0",
  );
});
