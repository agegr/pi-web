import { useEffect } from "react";
import { createFrontSession } from "@/lib/front-session";

let page: ReturnType<typeof createFrontSession> | null = null;
const frontSession = () => page ??= createFrontSession();

/** Tells this browser's other pages while `sessionId` is what the person looks at. */
export function useFrontSession(sessionId: string | null): void {
  useEffect(() => {
    const { show, update } = frontSession();
    show(sessionId);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      show(null);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [sessionId]);
}

/** Whether a page of this browser has the session in front of the person. */
export const isSessionInFront = (sessionId: string): Promise<boolean> => frontSession().isInFront(sessionId);
