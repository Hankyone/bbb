import { useSyncExternalStore } from "react";
import { isImeComposing } from "@bb/shared-ui/lib/ime-keyboard";

let historyRequested = false;
const listeners = new Set<() => void>();

function isEmptyEditorTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const editor = target.closest('[contenteditable="true"]');
  return editor !== null && editor.textContent.trim() === "";
}

function handleKeyDown(event: KeyboardEvent): void {
  if (
    event.key !== "ArrowUp" ||
    isImeComposing(event) ||
    !isEmptyEditorTarget(event.target)
  ) {
    return;
  }
  historyRequested = true;
  window.removeEventListener("keydown", handleKeyDown, true);
  for (const listener of listeners) {
    listener();
  }
}

function subscribeHistoryRequested(listener: () => void): () => void {
  listeners.add(listener);
  if (!historyRequested && listeners.size === 1) {
    window.addEventListener("keydown", handleKeyDown, true);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener("keydown", handleKeyDown, true);
    }
  };
}

function getHistoryRequestedSnapshot(): boolean {
  return historyRequested;
}

function getHistoryRequestedServerSnapshot(): boolean {
  return false;
}

export function resetPromptHistoryRequestedForTests(): void {
  historyRequested = false;
  window.removeEventListener("keydown", handleKeyDown, true);
  if (listeners.size > 0) {
    window.addEventListener("keydown", handleKeyDown, true);
  }
}

export function usePromptHistoryEnabled(): boolean {
  return useSyncExternalStore(
    subscribeHistoryRequested,
    getHistoryRequestedSnapshot,
    getHistoryRequestedServerSnapshot,
  );
}
