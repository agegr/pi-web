import { spawnSync } from "node:child_process";

const windows = process.platform === "win32";
// Windows PowerShell must discover its own built-in modules even when launched from pwsh.
const env = { ...process.env };
if (windows) delete env.PSModulePath;
const result = spawnSync(windows ? "powershell.exe" : "sh", [
  ...(windows ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "./build-driver.ps1"] : ["./build-driver.sh"]),
  ...process.argv.slice(2),
], { cwd: import.meta.dirname, env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
