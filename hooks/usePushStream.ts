import { useEffect, useRef } from "react";
import type { NotificationPreferences } from "@/lib/notification-preferences";
import { createPushStream, pushStreamSupported, type PushNotice } from "@/lib/push-stream";
import { getNotificationPreferences } from "./useNotificationPreferences";

/** Listens for every session's notifications while they are allowed and switched on. */
export function usePushStream(locale: string, preferences: NotificationPreferences, onNotice: (notice: PushNotice) => void): void {
  const onNoticeRef = useRef(onNotice);
  useEffect(() => { onNoticeRef.current = onNotice; }, [onNotice]);
  const streamRef = useRef<ReturnType<typeof createPushStream> | null>(null);

  useEffect(() => {
    if (!pushStreamSupported()) return;
    const stream = streamRef.current ??= createPushStream((notice) => onNoticeRef.current(notice));
    // The permission has no event of its own everywhere; it matters once the page is left.
    const update = () => {
      if (Notification.permission === "granted" && getNotificationPreferences().enabled) stream.start(locale);
      else stream.stop();
    };
    const retry = () => {
      update();
      stream.retryNow();
    };
    update();
    document.addEventListener("visibilitychange", retry);
    window.addEventListener("blur", update);
    window.addEventListener("online", retry);
    return () => {
      document.removeEventListener("visibilitychange", retry);
      window.removeEventListener("blur", update);
      window.removeEventListener("online", retry);
    };
  }, [locale, preferences]);

  useEffect(() => () => streamRef.current?.stop(), []);
}
