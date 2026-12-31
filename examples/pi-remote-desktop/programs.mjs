// Shared by the extension and its trial server. Tests use Node scripts in place of native programs.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const binary = (name) => join(import.meta.dirname, "bin", name + (process.platform === "win32" ? ".exe" : ""));
export const driverFile = () => process.env.PI_REMOTE_DESKTOP_DRIVER || binary("computer-use-driver");
export const soundFile = () => process.env.PI_REMOTE_DESKTOP_SOUND || binary("sound");

export function startProgram(file) {
  const script = file.endsWith(".mjs");
  return spawn(script ? process.execPath : file, script ? [file] : [], { cwd: homedir(), windowsHide: true });
}
