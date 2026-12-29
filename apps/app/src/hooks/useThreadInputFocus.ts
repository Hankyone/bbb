import { useEffect } from "react";
import { wsManager } from "@/lib/ws";

export function useThreadInputFocus(
  threadId: string,
  isFocused: boolean,
): void {
  useEffect(() => {
    if (!isFocused) return;
    const target = { kind: "thread-input", threadId } as const;
    let subscribed = false;
    const update = () => {
      const focused =
        document.visibilityState === "visible" && document.hasFocus();
      if (focused === subscribed) return;
      subscribed = focused;
      if (focused) wsManager.subscribe(target);
      else wsManager.unsubscribe(target);
    };
    update();
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
      document.removeEventListener("visibilitychange", update);
      if (subscribed) wsManager.unsubscribe(target);
    };
  }, [threadId, isFocused]);
}
