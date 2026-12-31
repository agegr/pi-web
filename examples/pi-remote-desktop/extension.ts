// /desktop: this computer's screen in a Pi Web tab. The picture and the input go through the binary
// channel of the command's web card (`onConnect` of pi-web/v1/claim-ui) to the driver in bin/.

import { hostname, platform } from "node:os";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Connection, Viewer } from "./desktop";

const isSupported = platform() === "darwin" || platform() === "win32";

export default function remoteDesktop(pi: ExtensionAPI) {
  let isOpen = false;

  // Pi Web makes a button of a status with a command in its key. Pi's terminal shows the label.
  pi.on("session_start", (_event, ctx) => {
    if (isSupported && ctx.hasUI && ctx.mode === "tui") ctx.ui.setStatus("command:/desktop", "Desktop");
  });

  pi.registerCommand("desktop", {
    description: "See and control this computer's screen",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") return ctx.ui.notify("The remote desktop needs an interactive session.", "warning");
      if (!isSupported) return ctx.ui.notify("The remote desktop requires macOS or Windows.", "warning");
      if (isOpen) return ctx.ui.notify("The remote desktop is already open.", "info");
      isOpen = true;
      try {
        await ctx.ui.custom<void>((_tui, theme, _keybindings, done) => {
          pi.events.emit("pi-web/v1/claim-ui", {
            entry: "./dist/desktop.mjs",
            placement: "panel",
            onConnect: (connection: Connection) => {
              const viewer = new Viewer(connection);
              return {
                onMessage: (message: Uint8Array) => viewer.onMessage(message),
                onClose: () => viewer.onClose(),
              };
            },
          });
          // What the CLI shows, and Pi Web where the card can't run. The first line names the tab.
          return {
            render: () => [
              theme.bold(`Desktop · ${hostname().replace(/\.local$/, "")}`),
              "",
              "The screen shows in Pi Web: open this session there.",
              theme.fg("dim", "esc to close"),
            ],
            invalidate: () => {},
            handleInput: (data: string) => { if (data === "\x1b") done(); },
          };
        });
      } finally {
        isOpen = false;
      }
    },
  });
}
