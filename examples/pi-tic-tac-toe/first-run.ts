// A hint shown once, in the first interactive session after the package is installed, so a
// new user knows what to try. Remembered by a small file in pi's agent dir; nothing calls the
// model or runs a tool on its own.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ExtensionAPI, getAgentDir } from "@earendil-works/pi-coding-agent";

export function hintOnce(pi: ExtensionAPI, name: string, message: string): void {
  pi.on("session_start", (_event, ctx) => {
    if (!ctx.hasUI || ctx.mode !== "tui") return;
    try {
      const dir = getAgentDir();
      mkdirSync(dir, { recursive: true });
      // "wx" fails when the file exists: shown already, here or in a session that started meanwhile.
      writeFileSync(join(dir, `${name}.json`), `${JSON.stringify({ hintShown: new Date().toISOString() })}\n`, { flag: "wx" });
    } catch {
      return;
    }
    ctx.ui.notify(message, "info");
  });
}
