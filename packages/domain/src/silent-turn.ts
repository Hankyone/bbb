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

const SILENT_ENDING = /(?:^|\n)[ \t]*::silent\s*$/u;

export function endsSilently(text: string): boolean {
  return SILENT_ENDING.test(text);
}

export function withoutSilentEnding(text: string): string {
  return endsSilently(text) ? text.replace(SILENT_ENDING, "").trimEnd() : text;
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
    replies.every((reply) => endsSilently(reply.text)) &&
    args.requests.length > 0 &&
    args.requests.every(
      (request) =>
        request.background === true || request.originPluginId !== undefined,
    )
  );
}
