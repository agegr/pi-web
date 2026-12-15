import { homedir } from "node:os";

// Keep this call across a module boundary. Next's file tracer evaluates
// homedir() inside path expressions and can glob the entire build user's
// profile on Windows when the checkout is on another drive (#2083).
export function runtimeHome(): string {
  return homedir();
}
