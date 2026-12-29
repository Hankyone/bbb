import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PromptDraftState } from "@bb/client-core";

interface MessageFollowupComposer {
  threadId: string;
  getCurrent(): PromptDraftState;
  setDraft(draft: PromptDraftState): void;
  focus(): void;
}

const MessageFollowupContext = createContext<MessageFollowupComposer | null>(
  null,
);

export function MessageFollowupProvider({
  children,
  threadId,
  getCurrent,
  setDraft,
  focus,
}: MessageFollowupComposer & { children: ReactNode }) {
  const composer = useMemo(
    () => ({ threadId, getCurrent, setDraft, focus }),
    [threadId, getCurrent, setDraft, focus],
  );
  return (
    <MessageFollowupContext.Provider value={composer}>
      {children}
    </MessageFollowupContext.Provider>
  );
}

export function useMessageFollowup(
  threadId: string,
): ((prompt: string) => void) | null {
  const composer = useContext(MessageFollowupContext);
  if (composer === null || composer.threadId !== threadId) return null;
  return (prompt) => {
    const current = composer.getCurrent();
    const separator =
      current.text.length === 0 || current.text.endsWith("\n\n")
        ? ""
        : current.text.endsWith("\n")
          ? "\n"
          : "\n\n";
    composer.setDraft({
      ...current,
      text: `${current.text}${separator}${prompt}`,
    });
    composer.focus();
  };
}
