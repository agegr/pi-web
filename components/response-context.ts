import { createContext } from "react";
import { builtInRegistry, type Registry } from "@/lib/response-registry";
import type { ResponseTree } from "@/lib/response-runtime";

export interface ResponseHostValue {
  session?: string;
  registry: Registry;
  insert?: (text: string) => void;
  ask?: (text: string) => Promise<void>;
  inspect?: (event: string, tree?: ResponseTree) => void;
  preview?: boolean;
}
export const ResponseHost = createContext<ResponseHostValue>({ registry: builtInRegistry });

// The Debug panel reads a mounted chat on demand. Never copy assistant content
// into the debug snapshot, analytics, localStorage or the server's event log.
export type ResponseInspection = { registry: Registry; messages: string[]; events: string[] };
const readers = new Map<string, () => ResponseInspection>();
export function registerResponseReader(session: string, read: () => ResponseInspection) {
  readers.set(session, read);
  return () => { if (readers.get(session) === read) readers.delete(session); };
}
export function inspectResponses(session: string | null) {
  return session ? readers.get(session)?.() : undefined;
}
