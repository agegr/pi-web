// The Mac's sound for one view: mac/sound.swift records it, in a process of its own beside the
// driver, which gives pictures alone. It runs only while somebody listens.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { Refusal } from "./driver";
import { Decoder, KIND } from "./frames";

/** The end of what it wrote to its log, for the reason it ended. */
const LOG_MAX = 500;
const FINISH_MS = 1000;

export class Sound {
  readonly #child: ChildProcessWithoutNullStreams;
  #isOver = false;

  /** `take` gets 20 ms at a time as an Opus packet, and an empty one where it falls quiet. `onEnd` hears why it ended by itself. */
  constructor(take: (packet: Uint8Array) => void, onEnd: (why: string) => void) {
    const file = process.env.PI_REMOTE_DESKTOP_SOUND || fileURLToPath(new URL("./bin/sound", import.meta.url));
    if (!existsSync(file)) throw new Refusal({ code: "no_sound", message: file });
    this.#child = spawn(file, [], { cwd: homedir(), stdio: "pipe" });
    let log = "";
    const end = (why: string) => {
      if (this.#isOver) return;
      this.close();
      onEnd(why);
    };
    const decoder = new Decoder(({ kind, body }) => { if (kind === KIND.sound) take(body); });
    this.#child.stdout.on("data", (chunk: Buffer) => {
      if (this.#isOver) return;
      try {
        decoder.push(chunk);
      } catch (error) {
        end(String(error));
      }
    });
    this.#child.stderr.on("data", (chunk: Buffer) => { log = (log + chunk.toString()).slice(-LOG_MAX); });
    this.#child.stdin.on("error", () => {});
    this.#child.once("error", (error) => end(error.message));
    this.#child.once("close", (code, signal) => end(log.trim() || String(signal ?? code)));
  }

  /** Nothing more of it comes. It ends with its input. */
  close(): void {
    if (this.#isOver) return;
    this.#isOver = true;
    this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), FINISH_MS);
    timer.unref();
    this.#child.once("close", () => clearTimeout(timer));
  }
}
