import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function buddy(pi: ExtensionAPI) {
  // Only the activity bit crosses the frame boundary. Keep the indicator on
  // across tool calls and retries until the whole run has settled.
  let active = false;
  let redraw: (() => void) | undefined;
  function activity(next: boolean) {
    if (active === next) return;
    active = next;
    redraw?.();
  }
  pi.on("agent_start", () => activity(true));
  pi.on("agent_settled", () => activity(false));

  pi.registerCommand("buddy", {
    description: "Visit the Pi Buddy railway station",
    handler: async (_args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("Pi Buddy needs an interactive session.", "warning");
        return;
      }
      if (redraw) {
        ctx.ui.notify("Pi Buddy is already open.", "info");
        return;
      }
      try {
        await ctx.ui.custom<void>((tui, _theme, _keys, done) => {
          redraw = () => tui.requestRender();
          pi.events.emit("pi-web/v1/claim-ui", {
            placement: "panel",
            entry: "./dist/buddy.mjs",
            props: () => ({ active }),
          });
          return {
            render: () => ["Pi Buddy", "   ___", "  [o o]", "  /[_]\\", "   |_|", "3D preview in Pi Web · Esc to close"],
            handleInput: (key) => {
              if (key === "\x1b") done();
            },
            invalidate() {},
          };
        });
      } finally {
        redraw = undefined;
      }
    },
  });
}
