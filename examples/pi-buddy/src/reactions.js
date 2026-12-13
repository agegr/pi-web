export const bowSeconds = 3;

// Pi sends snapshots, including on reconnect. Only a transition from an
// active run can trigger a one-shot reaction to its outcome.
export function reactions(props, show, reducedMotion) {
  let active = props?.active === true;
  let phase = props?.phase;
  let manual;
  let timer;
  let current;

  function scheduleRest() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!reducedMotion()) play("sitting");
    }, 120000);
  }

  function play(mode, seconds = 0) {
    clearTimeout(timer);
    current = mode;
    show(mode, !!manual);
    if (mode === "sitting" || mode === "bowing")
      timer = setTimeout(follow, mode === "sitting" ? 20000 : bowSeconds * 1000);
    else if (seconds) timer = setTimeout(() => play(manual ?? "idle"), seconds * 1000);
    else if (mode === "idle" && !active && !manual) scheduleRest();
  }

  function follow() {
    manual = undefined;
    if (!active) play("idle");
    else if (phase === "waiting" || phase === "compacting" || phase === "tool") play(phase);
    else play("typing");
  }
  follow();

  return {
    update(next) {
      const running = next?.active === true;
      if (running === active && phase === next?.phase) return;
      const wasActive = active;
      active = running;
      phase = next?.phase;
      if (active && !wasActive) manual = undefined;
      if (manual) return;
      if (active) follow();
      else if (wasActive && phase === "completed" && !reducedMotion()) play("bowing");
      else if (wasActive && phase === "failed") play("failed", 3.6);
      else play("idle");
    },
    select(mode) {
      if (mode === "auto") {
        if (manual || current === "sitting") follow();
        return;
      }
      manual = mode;
      play(mode);
    },
    tap(target) {
      if (current === "sitting") follow();
      if (target === "computer" && !active) play("typing", 5);
      else if (current === "idle" && !manual && !active) scheduleRest();
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}
