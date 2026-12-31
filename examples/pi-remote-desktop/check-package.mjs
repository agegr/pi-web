// Before the package is packed: it carries the programs of both systems, which no single computer
// builds. .github/workflows/remote-desktop.yml puts them together.
import assert from "node:assert/strict";
import { accessSync, constants } from "node:fs";
import { join } from "node:path";

assert.notEqual(process.platform, "win32", "Pack it on macOS or Linux: Windows does not keep the Mac programs executable");
const bin = join(import.meta.dirname, "bin");
for (const name of ["computer-use-driver", "sound"]) accessSync(join(bin, name), constants.X_OK);
for (const name of ["computer-use-driver.exe", "sound.exe", "driver-LICENSES", "opus-LICENSE"]) accessSync(join(bin, name));
