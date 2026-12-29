import { renderTemplate } from "@bb/templates";
import {
  listLatestThreadMessageTexts,
  type DbQueryConnection,
  type ThreadMessageText,
} from "@bb/db";
import { displayWidth, truncateToWidth } from "@bb/text-utils";
import type { LoggedWorkSessionDeps } from "../../types.js";
import type { AiFailureReason } from "../ai/ai-services.js";
import { sanitizeGeneratedTitle } from "./title-generation.js";

const LATEST_USER_MESSAGES = 6;
const LATEST_AGENT_MESSAGES = 3;
const USER_MESSAGE_WIDTH = 400;
const AGENT_MESSAGE_WIDTH = 600;
const CONVERSATION_BUDGET = 6_000;

export type ThreadRetitleOutcome =
  | { ok: true; title: string }
  | {
      ok: false;
      reason: AiFailureReason | "no-messages";
      message: string;
    };

function clampMessage(text: string, width: number): string {
  const normalized = text.replace(/\s+/gu, " ").trim();
  return displayWidth(normalized) <= width
    ? normalized
    : `${truncateToWidth(normalized, width - 1)}…`;
}

export function renderThreadRetitlePrompt(
  messages: readonly ThreadMessageText[],
  hasEarlier: boolean,
): string | null {
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);
  const lines: string[] = [];
  let size = 0;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const message = ordered[index]!;
    const line =
      message.kind === "user_message"
        ? `User: ${clampMessage(message.text, USER_MESSAGE_WIDTH)}`
        : `Agent: ${clampMessage(message.text, AGENT_MESSAGE_WIDTH)}`;
    if (lines.length > 0 && size + line.length + 1 > CONVERSATION_BUDGET) {
      break;
    }
    size += line.length + 1;
    lines.unshift(line);
  }
  if (lines.length === 0) {
    return null;
  }
  const omitted = hasEarlier || lines.length < ordered.length;
  return renderTemplate("retitleThread", {
    conversation: [
      ...(omitted ? ["(earlier messages left out)"] : []),
      ...lines,
    ].join("\n"),
  });
}

export function buildThreadRetitlePrompt(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const userMessages = listLatestThreadMessageTexts(db, {
    threadId,
    kind: "user_message",
    limit: LATEST_USER_MESSAGES + 1,
  });
  const agentMessages = listLatestThreadMessageTexts(db, {
    threadId,
    kind: "assistant_message",
    limit: LATEST_AGENT_MESSAGES,
  });
  const hasEarlier = userMessages.length > LATEST_USER_MESSAGES;
  const keptUser = userMessages.slice(0, LATEST_USER_MESSAGES);
  const oldestUserSeq = keptUser.at(-1)?.seq ?? 0;
  return renderThreadRetitlePrompt(
    [
      ...keptUser,
      ...(hasEarlier
        ? agentMessages.filter((message) => message.seq > oldestUserSeq)
        : agentMessages),
    ],
    hasEarlier,
  );
}

export async function generateThreadRetitle(
  deps: LoggedWorkSessionDeps,
  threadId: string,
): Promise<ThreadRetitleOutcome> {
  const prompt = buildThreadRetitlePrompt(deps.db, threadId);
  if (prompt === null) {
    return {
      ok: false,
      reason: "no-messages",
      message: "This thread has no messages to title yet",
    };
  }
  const outcome = await deps.aiServices.complete({
    task: "thread-retitle",
    label: "Thread retitle",
    log: { threadId },
    prompt,
    quality: "thorough",
  });
  if (!outcome.ok) {
    return { ok: false, reason: outcome.reason, message: outcome.message };
  }
  const title = sanitizeGeneratedTitle(outcome.text);
  return title === null
    ? {
        ok: false,
        reason: "failed",
        message: "The AI service returned no title",
      }
    : { ok: true, title };
}
