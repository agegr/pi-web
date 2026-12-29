// The running driver (adapted from driver-process.ts of pi-roam-computer-use; MIT, Copyright (c) 2026
// Mario Zechner): one process on this computer, spoken to in frames over its input and output.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { Decoder, encodeJson, frameHead, KIND, type Message, parseJson, PROTOCOL } from "./frames";

type Fields = Record<string, unknown>;

/** Why something was refused, `code` as the driver's (docs/protocol.md there) or one of this extension's. */
export class Refusal extends Error {
  readonly fields: Fields;
  constructor(fields: Fields) {
    super(String(fields.message));
    this.fields = fields;
  }
}

const HELLO_MS = 20_000;
const ANSWER_MS = 45_000;
/** How long the driver may take to finish once its input ends. */
const FINISH_MS = 6000;
/** The end of what it wrote to its log, for the reason it ended. */
const LOG_MAX = 2000;

/** The driver's file: the one the environment names, or the one `npm run driver` built. */
function driverFile(): string {
  const file = process.env.PI_REMOTE_DESKTOP_DRIVER || fileURLToPath(new URL("./bin/computer-use-driver", import.meta.url));
  if (!existsSync(file)) throw new Refusal({ code: "no_driver", message: file });
  return file;
}

export class Driver {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #waiting = new Map<number, { resolve: (fields: Fields) => void; reject: (error: Error) => void }>();
  /** Who gets the frames of each stream as they come. */
  readonly #streams = new Map<number, (frame: Uint8Array) => void>();
  #last = 0;
  #log = "";
  #over: Refusal | null = null;
  readonly #onEnd: (why: Refusal) => void;

  private constructor(file: string, hello: () => void, onEnd: (why: Refusal) => void) {
    this.#onEnd = onEnd;
    this.#child = spawn(file, [], { cwd: homedir(), stdio: "pipe" });
    const decoder = new Decoder((message) => this.#take(message, hello), (frame) => this.#pass(frame));
    this.#child.stdout.on("data", (chunk: Buffer) => {
      if (this.#over) return;
      try {
        decoder.push(chunk);
      } catch (error) {
        this.#end(`it broke its protocol: ${String(error)}`);
      }
    });
    this.#child.stderr.on("data", (chunk: Buffer) => { this.#log = (this.#log + chunk.toString()).slice(-LOG_MAX); });
    // A write after its end: `close` says so.
    this.#child.stdin.on("error", () => {});
    this.#child.once("error", (error) => this.#end(error.message));
    this.#child.once("close", (code, signal) => this.#end(`${signal ?? code ?? ""} ${this.#log.trim()}`.trim()));
  }

  /** Starts it and waits until it speaks. `onEnd` hears once that it is over, for any reason. */
  static async start(onEnd: (why: Refusal) => void): Promise<Driver> {
    const file = driverFile();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Driver>((resolve, reject) => {
        const driver: Driver = new Driver(file, () => resolve(driver), (why) => { reject(why); onEnd(why); });
        timer = setTimeout(() => driver.#end("it did not start in time"), HELLO_MS);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /** Asks it `request`; rejects with its `Refusal`. */
  ask(request: Fields, id = ++this.#last): Promise<Fields> {
    if (this.#over) return Promise.reject(this.#over);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        this.#tell({ do: "cancel", request: id });
        reject(new Refusal({ code: "failed", message: "the driver did not answer in time" }));
      }, ANSWER_MS);
      const settled = <T>(act: (value: T) => void) => (value: T) => {
        clearTimeout(timer);
        this.#waiting.delete(id);
        act(value);
      };
      this.#waiting.set(id, { resolve: settled(resolve), reject: settled(reject) });
      this.write(encodeJson(KIND.request, id, request));
    });
  }

  /** Starts the stream `request` asks for: its id is on each of its frames, which go to `take` as they are. */
  stream(request: Fields, take: (frame: Uint8Array) => void): { id: number; answer: Promise<Fields> } {
    const id = ++this.#last;
    this.#streams.set(id, take);
    const answer = this.ask(request, id);
    // Whatever kept it from starting, the driver hears that nobody wants it: it may start late.
    answer.catch(() => this.endStream(id));
    return { id, answer };
  }

  /** Ends a stream: nothing more of it comes, and what its viewer held down is let go. */
  endStream(id: number): void {
    if (this.#streams.delete(id)) this.#tell({ do: "unview", stream: id });
  }

  /** Sends whole frames; dropped once it is over. */
  write(frames: Uint8Array): void {
    if (!this.#over) this.#child.stdin.write(frames);
  }

  close(): void {
    this.#end("it was stopped");
  }

  #tell(request: Fields): void {
    this.write(encodeJson(KIND.request, ++this.#last, request));
  }

  #take({ kind, id, body }: Message, hello: () => void): void {
    if (kind === KIND.hello) {
      const { protocol } = parseJson(body);
      if (protocol === PROTOCOL) hello();
      else this.#end(`it speaks protocol ${String(protocol)}, not ${PROTOCOL}`);
    } else if (kind === KIND.answer) this.#waiting.get(id)?.resolve(parseJson(body));
    else if (kind === KIND.failure) this.#waiting.get(id)?.reject(new Refusal(parseJson(body)));
  }

  #pass(frame: Uint8Array): boolean {
    const { kind, id } = frameHead(frame);
    if (kind !== KIND.video && kind !== KIND.still && kind !== KIND.event) return false;
    this.#streams.get(id)?.(frame);
    return true;
  }

  #end(why: string): void {
    if (this.#over) return;
    const over = new Refusal({ code: "driver_ended", message: `The driver ended: ${why}` });
    this.#over = over;
    for (const { reject } of [...this.#waiting.values()]) reject(over);
    this.#streams.clear();
    this.#child.stdin.end();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), FINISH_MS);
    timer.unref();
    this.#child.once("close", () => clearTimeout(timer));
    this.#onEnd(over);
  }
}
