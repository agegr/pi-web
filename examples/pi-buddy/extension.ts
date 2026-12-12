import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function buddy(pi: ExtensionAPI) {
  // Only coarse activity reaches the frame. Never forward tool arguments,
  // results, messages, prompt titles or compaction summaries.
  type Phase = "tool" | "waiting" | "compacting" | "completed" | "failed";
  let snapshot: { active: boolean; phase?: Phase } = { active: false };
  let running = false;
  let compacting = false;
  let result: "completed" | "failed" | undefined;
  const tools = new Map<string, "waiting" | "tool">();
  let redraw: (() => void) | undefined;

  // Pi Web turns a command status into a button. Pi's terminal shows the label.
  pi.on("session_start", (_event, ctx) => {
    if (ctx.hasUI && ctx.mode === "tui") ctx.ui.setStatus("command:/buddy", "Pi Buddy");
  });

  function publish(finished?: Phase) {
    const active = running || compacting;
    let phase = finished;
    if (compacting) phase = "compacting";
    else if (tools.size) phase = [...tools.values()].includes("waiting") ? "waiting" : "tool";
    if (snapshot.active === active && snapshot.phase === phase) return;
    snapshot = phase ? { active, phase } : { active };
    redraw?.();
  }

  pi.on("agent_start", () => {
    running = true;
    result = undefined;
    publish();
  });
  pi.on("tool_execution_start", ({ toolCallId, toolName }) => {
    if (!running) return;
    // The panel itself is a long-lived custom prompt, so generic prompt
    // events cannot identify nested questions while it is open.
    tools.set(toolCallId, toolName === "ask_user" ? "waiting" : "tool");
    publish();
  });
  pi.on("tool_execution_end", ({ toolCallId }) => {
    if (tools.delete(toolCallId)) publish();
  });
  pi.on("session_before_compact", () => {
    compacting = true;
    publish();
  });
  pi.on("session_compact", () => {
    compacting = false;
    publish();
  });
  pi.on("session_compact_failed", ({ aborted }) => {
    compacting = false;
    publish(running || aborted ? undefined : "failed");
  });
  // A turn can be retried or followed by another. React only once Pi settles.
  pi.on("agent_before_settle", ({ outcome }) => {
    result = outcome === "error" ? "failed" : outcome === "completed" ? "completed" : undefined;
  });
  pi.on("agent_settled", ({ aborted }) => {
    running = false;
    tools.clear();
    publish(aborted ? undefined : result);
    result = undefined;
  });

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
            props: () => snapshot,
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
