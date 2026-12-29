import type { AgentMessagePhase } from "./provider-event.js";
import type { TurnRequestEventData } from "./thread-events.js";

export const SILENT_REPLY = "::silent";

export interface TurnReply {
  phase?: AgentMessagePhase;
  text: string;
}

export type TurnRequestOrigin = Pick<
  TurnRequestEventData,
  "background" | "originPluginId"
>;

export function isSilentReply(text: string): boolean {
  return text.trim() === SILENT_REPLY;
}

export function listFinalReplies<Reply extends TurnReply>(
  messages: readonly Reply[],
): Reply[] {
  const written = messages.filter((message) => message.text.trim().length > 0);
  const final = written.filter((message) => message.phase === "final");
  return final.length > 0 ? final : written.slice(-1);
}

export function isSilentTurn(args: {
  messages: readonly TurnReply[];
  requests: readonly TurnRequestOrigin[];
}): boolean {
  const replies = listFinalReplies(args.messages);
  return (
    replies.length > 0 &&
    replies.every((reply) => isSilentReply(reply.text)) &&
    args.requests.length > 0 &&
    args.requests.every(
      (request) =>
        request.background === true || request.originPluginId !== undefined,
    )
  );
}
