/**
 * Adjacent tool calls, merged into one row.
 *
 * A run's steps repeat: five reads in a row, six shell commands in a row. Each
 * on its own line, a stretch of work reads as a list of near-identical rows,
 * and the eye has nothing to hold on to. One row that says `read ×5` says the
 * same thing in a fifth of the space, and the five are one click away.
 *
 * What bounds a run is the model's own words: a response that wrote text ends
 * the run on either side of it. A group holds the whole stretch, written or
 * not, so a run being written shows one row however long it gets; it starts
 * collapsed, which is what keeps a running turn from growing. A run's identity
 * is its first member, never its last or its length: a run that grows while it
 * streams would otherwise remount and lose the reader's place.
 */

import { CODEMODE_TOOL_NAME } from "./codemode-view";
import {
  isApplyPatchToolName,
  isEditToolName,
  isReadToolName,
  isShellToolName,
  isWriteToolName,
} from "./tool-names";
import type { AssistantContentBlock, ToolCallContent } from "./types";

export type ToolFamily =
  | "execute"
  | "explore"
  | "changes"
  | "codemode"
  | "subagent"
  | "other";

/** Read-only searches, which answer "where is it" and read alike in a run. */
const SEARCH_TOOL_NAMES = new Set(["grep", "glob", "ls", "find", "head", "rg"]);
/** The subagent control tools, lower-cased: `Agent` and the two that follow one. */
const SUBAGENT_TOOL_NAMES = new Set(["agent", "get_subagent_result", "steer_subagent"]);

/** The family a tool call belongs to, for the purpose of merging neighbours. */
export function toolCallFamily(toolName: string): ToolFamily {
  const name = toolName.toLowerCase();
  if (isShellToolName(name)) return "execute";
  if (isReadToolName(name) || SEARCH_TOOL_NAMES.has(name)) return "explore";
  if (isEditToolName(name) || isWriteToolName(name) || isApplyPatchToolName(name)) return "changes";
  if (name === CODEMODE_TOOL_NAME) return "codemode";
  if (SUBAGENT_TOOL_NAMES.has(name)) return "subagent";
  return "other";
}

/** Families whose members read alike enough that a run of them says more merged. */
const MERGEABLE: ReadonlySet<ToolFamily> = new Set<ToolFamily>([
  "execute",
  "explore",
  "changes",
  "codemode",
  "subagent",
]);

/** What one item brings to a run: its family, and how many calls it stands for. */
export interface ToolRunMembership {
  /** Null when the item cannot join a run: no calls of one family, or the model's own words. */
  family: ToolFamily | null;
  /** How many calls the item stands for; one response may ask for several. */
  callCount: number;
  /** The first call's tool name, which is what a run's row labels itself with. */
  toolName?: string;
}

/** An item that brings nothing to a run: the model's own words, or a custom message. */
export const NO_TOOL_RUN: ToolRunMembership = { family: null, callCount: 0 };

/**
 * The family a stored response's calls could merge into, or a null family when
 * they cannot.
 *
 * A response may ask for several calls at once, so it can stand for more than
 * one: they all have to be of one family. A thought beside them is commentary
 * on the calls rather than a block of its own, so it does not end a run — but
 * the model's own words do, wherever in the response they sit.
 */
export function responseToolFamily(blocks: readonly AssistantContentBlock[]): ToolRunMembership {
  const calls = blocks.filter((block): block is ToolCallContent => block.type === "toolCall");
  if (calls.length === 0) return NO_TOOL_RUN;
  if (blocks.some((block) => block.type !== "toolCall" && block.type !== "thinking")) return NO_TOOL_RUN;
  const family = toolCallFamily(calls[0].toolName);
  if (family === "other" || !calls.every((call) => toolCallFamily(call.toolName) === family)) return NO_TOOL_RUN;
  return { family, toolName: calls[0].toolName, callCount: calls.length };
}

export interface ToolRunItem<T> {
  kind: "single" | "run";
  /** Everything the run holds, in order. */
  items: T[];
  /** The tool calls the run holds, which is what its count says. One member may
   *  stand for several: a response that asks for parallel calls. */
  callCount: number;
  family: ToolFamily;
  /** The first member, which is what a run's identity is anchored to. */
  first: T;
}

/**
 * `items` in order, with a stretch's tool calls merged.
 *
 * `membershipOf` returns a null family for an item that cannot join a run — the
 * model's own words, a thought with no call beside it — and such an item both
 * stands alone and ends the run on either side of it.
 */
export function groupAdjacentToolCalls<T>(
  items: readonly T[],
  membershipOf: (item: T) => ToolRunMembership,
  options: { minRunLength?: number } = {},
): ToolRunItem<T>[] {
  const minRunLength = options.minRunLength ?? 2;
  const groups: ToolRunItem<T>[] = [];
  let run: { item: T; calls: number }[] = [];
  let runFamily: ToolFamily | null = null;
  const callCount = (list: readonly { item: T; calls: number }[]) => list.reduce((total, member) => total + member.calls, 0);

  const emitSingles = (list: readonly { item: T; calls: number }[], family: ToolFamily) => {
    for (const member of list) {
      groups.push({ kind: "single", items: [member.item], callCount: member.calls, family, first: member.item });
    }
  };

  const closeRun = () => {
    if (run.length === 0) return;
    if (runFamily !== null && MERGEABLE.has(runFamily) && callCount(run) >= minRunLength) {
      groups.push({
        kind: "run",
        items: run.map((member) => member.item),
        callCount: callCount(run),
        family: runFamily,
        first: run[0].item,
      });
    } else {
      emitSingles(run, runFamily ?? "other");
    }
    run = [];
    runFamily = null;
  };

  for (const item of items) {
    const { family, callCount: calls } = membershipOf(item);
    if (family === null || !MERGEABLE.has(family)) {
      closeRun();
      groups.push({ kind: "single", items: [item], callCount: calls, family: family ?? "other", first: item });
      continue;
    }
    if (runFamily !== null && runFamily !== family) closeRun();
    if (runFamily === null) runFamily = family;
    run.push({ item, calls });
  }
  closeRun();
  return groups;
}
