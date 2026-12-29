import { NextResponse } from "next/server";
import {
  attachSessionProjectInfo,
  getSessionListVersion,
  listAllSessions,
  listSessionSummaries,
  mergeSessionLists,
} from "@/lib/session-reader";
import {
  getAwaitingInputRpcSessionIds,
  getCompletionNotificationSuppressedRpcSessionIds,
  getRpcSessionInfos,
  getRunningRpcSessionIds,
  withSubagentDisplayStatus,
} from "@/lib/rpc-manager";
import { sessionListAnswer, sessionListRows, type SessionListRows } from "@/lib/session-list-answer";
import type { SessionInfo } from "@/lib/types";
import { startServerPerf } from "@/lib/perf";

export const dynamic = "force-dynamic";

// The cached persisted list (one array per generation), sorted and with its ids, once.
const sortedPersisted = new WeakMap<SessionInfo[], { sorted: SessionInfo[]; ids: Set<string> }>();

function persistedView(persisted: SessionInfo[]) {
  let view = sortedPersisted.get(persisted);
  if (!view) {
    view = { sorted: mergeSessionLists(persisted, []), ids: new Set(persisted.map((session) => session.id)) };
    sortedPersisted.set(persisted, view);
  }
  return view;
}

export async function GET(req: Request) {
  const perf = startServerPerf("GET /api/sessions");
  try {
    const searchParams = new URL(req.url).searchParams;
    const force = searchParams.get("force") === "1";
    // `summary=1` serves header/stat metadata so the sidebar can paint without
    // waiting for every session transcript to be parsed.
    const summary = searchParams.get("summary") === "1";
    perf?.span("start");
    const persistedSessionsPromise = summary
      ? listSessionSummaries()
      : listAllSessions({ force });
    // Capture before awaiting: mutations during the scan still require a later refresh.
    const sessionListVersion = getSessionListVersion();
    const persisted = persistedView(await persistedSessionsPromise);
    // A persisted row wins over a live one (mergeSessionLists()): only the others are read.
    const runtimeSessions = await attachSessionProjectInfo(getRpcSessionInfos({ listed: persisted.ids }));
    perf?.span("scan+projects");
    const sessions = withSubagentDisplayStatus(
      runtimeSessions.length > 0 ? mergeSessionLists(persisted.sorted, runtimeSessions) : persisted.sorted,
    );
    // A summary answer is not kept: the page's next load asks for the whole list.
    const answer = summary ? null : sessionListAnswer(sessions);
    const { array, removed, after }: SessionListRows = answer
      ? sessionListRows(answer, searchParams.get("since"))
      : { array: JSON.stringify(sessions) };
    const rest = JSON.stringify({
      ...(removed ? { removedSessionIds: removed, afterSessionIds: after } : {}),
      ...(answer ? { listToken: answer.token } : {}),
      sessionListVersion,
      runningSessionIds: getRunningRpcSessionIds(),
      awaitingInputSessionIds: getAwaitingInputRpcSessionIds(),
      completionNotificationSuppressedSessionIds: getCompletionNotificationSuppressedRpcSessionIds(),
    });
    const response = new NextResponse(`{"sessions":${array},${rest.slice(1)}`, {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
    return perf?.attach(response) ?? response;
  } catch (error) {
    return NextResponse.json(
      { error: String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
