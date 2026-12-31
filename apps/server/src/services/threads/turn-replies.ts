import {
  findLastRootStoredTurnStarted,
  getTurnFinalAgentMessageEventRow,
  listStoredClientTurnRequestRowsByKeys,
  listTurnInputAcceptedRows,
  listTurnRootAgentMessageEventRows,
  type StoredEventRow,
} from "@bb/db";
import {
  endsSilently,
  withoutSilentEnding,
  isSilentTurn,
  listFinalReplies,
  type TurnReply,
  type TurnRequestOrigin,
} from "@bb/domain";
import {
  readStored,
  readStoredEvent,
  type StoredEventReaderDeps,
} from "./thread-data.js";

interface TurnKey {
  threadId: string;
  turnId: string;
}

function replyOf(
  deps: StoredEventReaderDeps,
  row: StoredEventRow,
): TurnReply | null {
  const event = readStoredEvent(deps.logger, row);
  return event?.type === "item/completed" && event.item.type === "agentMessage"
    ? event.item
    : null;
}

export function getTurnFinalOutput(
  deps: StoredEventReaderDeps,
  turn: TurnKey,
): string | null {
  const row = getTurnFinalAgentMessageEventRow(deps.db, turn);
  const text = row === null ? null : (replyOf(deps, row)?.text ?? null);
  if (text === null || text.trim().length === 0) return null;
  if (!endsSilently(text)) return text;
  const messages = listTurnRootAgentMessageEventRows(deps.db, turn).flatMap(
    (message) => replyOf(deps, message) ?? [],
  );
  const spoken = listFinalReplies(messages).filter(
    (reply) => !endsSilently(reply.text),
  );
  return spoken.at(-1)?.text ?? (withoutSilentEnding(text) || null);
}

export function getLatestTurnFinalOutput(
  deps: StoredEventReaderDeps,
  threadId: string,
): string | null {
  const turn = findLastRootStoredTurnStarted(deps.db, { threadId });
  return turn
    ? getTurnFinalOutput(deps, { threadId, turnId: turn.turnId })
    : null;
}

export function isLatestTurnSilent(
  deps: StoredEventReaderDeps,
  threadId: string,
): boolean {
  const started = findLastRootStoredTurnStarted(deps.db, { threadId });
  if (started === null) return false;
  const turn = { threadId, turnId: started.turnId };
  const last = getTurnFinalAgentMessageEventRow(deps.db, turn);
  const lastReply = last === null ? null : replyOf(deps, last);
  if (lastReply === null || !endsSilently(lastReply.text)) return false;
  const messages: TurnReply[] = [];
  for (const row of listTurnRootAgentMessageEventRows(deps.db, turn)) {
    const reply = replyOf(deps, row);
    if (reply === null) return false;
    messages.push(reply);
  }
  const requests: TurnRequestOrigin[] = [];
  for (const accepted of listTurnInputAcceptedRows(deps.db, turn)) {
    const input = readStoredEvent(deps.logger, accepted);
    if (input?.type !== "turn/input/accepted") return false;
    const rows = readStored(deps.logger, accepted, () =>
      listStoredClientTurnRequestRowsByKeys(deps.db, {
        keys: [
          {
            acceptedSequence: accepted.sequence,
            requestId: input.clientRequestId,
            threadId,
          },
        ],
      }),
    );
    const [row] = rows ?? [];
    const request =
      row === undefined ? null : readStoredEvent(deps.logger, row);
    if (request?.type !== "client/turn/requested") return false;
    requests.push(request);
  }
  return isSilentTurn({ messages, requests });
}
