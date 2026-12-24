import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { usePageHidden } from "@/hooks/usePageHidden";
import {
  createNoticeId,
  NOTICE_EXIT_ANIMATION_MS,
  NOTICE_VISIBLE_MS,
  noticeReducer,
  type NoticeItem,
  type NoticeType,
} from "@/lib/notice-queue";

/**
 * The notice shelf's state: `addNotice` queues one, each shows for NOTICE_VISIBLE_MS and
 * then animates out, and `setNoticePaused` holds the countdown while one is hovered or focused.
 * A hidden page holds it too: what a background tab says waits for the reader.
 */
export function useNoticeQueue(): {
  notices: NoticeItem[];
  addNotice: (notice: { id?: string; message: string; type?: NoticeType }) => void;
  setNoticePaused: Dispatch<SetStateAction<string | null>>;
} {
  const [noticeState, dispatchNotice] = useReducer(noticeReducer, { visible: [], pending: [] });

  const addNotice = useCallback((notice: { id?: string; message: string; type?: NoticeType }) => {
    const message = notice.message.trim();
    if (!message) return;
    dispatchNotice({
      type: "add",
      notice: {
        id: notice.id ?? createNoticeId(),
        message,
        type: notice.type ?? "info",
      },
    });
  }, []);

  // Pause notice expiry while hovered or focused.
  // The remainingMs/startedAt/oldestId refs implement a true pause-and-resume instead of resetting the 5s timer.
  const [pausedNoticeId, setPausedNoticeId] = useState<string | null>(null);
  const pageHidden = usePageHidden();
  const noticeRemainingMsRef = useRef(NOTICE_VISIBLE_MS);
  const noticeTimerStartedAtRef = useRef<number | null>(null);
  const noticeOldestIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (noticeState.visible.length === 0) {
      noticeOldestIdRef.current = null;
      return;
    }
    const exiting = noticeState.visible.find((notice) => notice.exiting);
    if (exiting) {
      const t = setTimeout(() => {
        dispatchNotice({ type: "remove", id: exiting.id });
      }, NOTICE_EXIT_ANIMATION_MS);
      return () => clearTimeout(t);
    }
    const oldest = noticeState.visible[0];
    if (!oldest) return;
    // Oldest visible notice changed; restart the countdown
    if (noticeOldestIdRef.current !== oldest.id) {
      noticeOldestIdRef.current = oldest.id;
      noticeRemainingMsRef.current = NOTICE_VISIBLE_MS;
    }
    if (pageHidden || noticeState.visible.some((notice) => notice.id === pausedNoticeId)) return;
    noticeTimerStartedAtRef.current = Date.now();
    const t = setTimeout(() => {
      dispatchNotice({ type: "mark_oldest_exiting" });
    }, noticeRemainingMsRef.current);
    return () => {
      clearTimeout(t);
      // Accrue the elapsed time so the countdown resumes from the remaining time
      if (noticeTimerStartedAtRef.current !== null) {
        noticeRemainingMsRef.current = Math.max(
          0,
          noticeRemainingMsRef.current - (Date.now() - noticeTimerStartedAtRef.current),
        );
        noticeTimerStartedAtRef.current = null;
      }
    };
  }, [noticeState.visible, pageHidden, pausedNoticeId]);

  return { notices: noticeState.visible, addNotice, setNoticePaused: setPausedNoticeId };
}
